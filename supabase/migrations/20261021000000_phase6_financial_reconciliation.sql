CREATE TABLE public.financial_reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  provider text,
  status text NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  records_examined integer NOT NULL DEFAULT 0 CHECK (records_examined >= 0),
  records_matched integer NOT NULL DEFAULT 0 CHECK (records_matched >= 0),
  exceptions_found integer NOT NULL DEFAULT 0 CHECK (exceptions_found >= 0),
  failure_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  started_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  CHECK ((status = 'RUNNING' AND completed_at IS NULL) OR (status <> 'RUNNING' AND completed_at IS NOT NULL))
);

CREATE INDEX financial_reconciliation_runs_org_idx
  ON public.financial_reconciliation_runs (organization_id, started_at DESC);

CREATE TABLE public.financial_reconciliation_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  provider text,
  exception_type text NOT NULL CHECK (length(btrim(exception_type)) > 0),
  severity text NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  fingerprint text NOT NULL CHECK (length(btrim(fingerprint)) > 0),
  summary text NOT NULL CHECK (length(btrim(summary)) > 0),
  source_type text,
  source_id uuid,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'IGNORED')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count > 0),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  resolution_reason text,
  last_run_id uuid REFERENCES public.financial_reconciliation_runs(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (status = 'OPEN' AND resolved_at IS NULL AND resolved_by IS NULL AND resolution_reason IS NULL)
    OR (status <> 'OPEN' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL
      AND length(btrim(resolution_reason)) >= 10)
  )
);

CREATE UNIQUE INDEX financial_reconciliation_open_fingerprint_uidx
  ON public.financial_reconciliation_exceptions (organization_id, fingerprint)
  WHERE status = 'OPEN';
CREATE INDEX financial_reconciliation_exceptions_org_idx
  ON public.financial_reconciliation_exceptions (organization_id, status, last_seen_at DESC);

CREATE TABLE public.financial_accounting_mappings (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  account_code text NOT NULL CHECK (length(btrim(account_code)) > 0),
  accounting_account_id uuid NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, account_code),
  FOREIGN KEY (organization_id, accounting_account_id)
    REFERENCES public.accounting_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.financial_reconciliation_adjustments (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 10),
  entries jsonb NOT NULL CHECK (jsonb_typeof(entries) = 'array'),
  financial_ledger_transaction_id uuid NOT NULL,
  accounting_journal_id uuid NOT NULL,
  exception_id uuid REFERENCES public.financial_reconciliation_exceptions(id) ON DELETE RESTRICT,
  reversal_of uuid,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, financial_ledger_transaction_id)
    REFERENCES public.financial_ledger_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, accounting_journal_id)
    REFERENCES public.accounting_journals(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, reversal_of)
    REFERENCES public.financial_ledger_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX financial_reconciliation_adjustments_org_idx
  ON public.financial_reconciliation_adjustments (organization_id, created_at DESC);

ALTER TABLE public.provider_events
  ADD COLUMN delivery_count integer NOT NULL DEFAULT 1 CHECK (delivery_count > 0),
  ADD COLUMN last_received_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION public.record_provider_event_delivery(
  _organization_id uuid,
  _provider text,
  _provider_event_id text
)
RETURNS TABLE (id uuid, processing_status text, received_at timestamptz, delivery_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_event public.provider_events;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the service role may record provider event deliveries';
  END IF;
  UPDATE public.provider_events AS event
  SET delivery_count = event.delivery_count + 1,
      last_received_at = now()
  WHERE event.organization_id = _organization_id
    AND event.provider = _provider
    AND event.provider_event_id = _provider_event_id
  RETURNING event.* INTO v_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider event to record was not found';
  END IF;
  RETURN QUERY SELECT v_event.id, v_event.processing_status, v_event.received_at, v_event.delivery_count;
END;
$$;

REVOKE ALL ON FUNCTION public.record_provider_event_delivery(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_provider_event_delivery(uuid, text, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.post_financial_ledger_transaction(
  _organization_id uuid,
  _currency text,
  _source_type text,
  _source_id uuid,
  _description text,
  _entries jsonb,
  _reversal_of uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_transaction_id uuid;
  v_original public.financial_ledger_transactions;
  v_existing public.financial_ledger_transactions;
  v_entry_count integer;
  v_debits numeric;
  v_credits numeric;
  v_existing_entries jsonb;
  v_requested_entries jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
    AND (
      v_uid IS NULL
      OR NOT public.has_org_role(
        v_uid,
        _organization_id,
        ARRAY['owner'::public.app_role, 'manager'::public.app_role]
      )
    ) THEN
    RAISE EXCEPTION 'Not authorized to post financial ledger transactions';
  END IF;
  IF _currency IS NULL OR _currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'Currency must be a three-letter uppercase code';
  END IF;
  IF _source_type IS NULL OR length(btrim(_source_type)) = 0 OR _source_id IS NULL THEN
    RAISE EXCEPTION 'A source type and unique source reference are required';
  END IF;
  IF jsonb_typeof(_entries) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Entries must be a JSON array';
  END IF;

  SELECT
    count(*)::integer,
    COALESCE(sum((entry->>'amount')::numeric) FILTER (WHERE entry->>'entry_type' = 'DEBIT'), 0),
    COALESCE(sum((entry->>'amount')::numeric) FILTER (WHERE entry->>'entry_type' = 'CREDIT'), 0)
  INTO v_entry_count, v_debits, v_credits
  FROM jsonb_array_elements(_entries) AS entry;
  IF v_entry_count < 2 OR v_debits <= 0 OR v_debits <> v_credits THEN
    RAISE EXCEPTION 'Financial ledger entries must contain at least two positive, balanced debit and credit lines';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_entries) AS entry
    WHERE entry->>'entry_type' NOT IN ('DEBIT', 'CREDIT')
      OR COALESCE(length(btrim(entry->>'account_code')), 0) = 0
      OR (entry->>'amount') IS NULL
      OR (entry->>'amount')::numeric <= 0
      OR (entry->>'amount')::numeric = 'NaN'::numeric
      OR round((entry->>'amount')::numeric, 6) <> (entry->>'amount')::numeric
  ) THEN
    RAISE EXCEPTION 'Each ledger entry requires an account code, valid entry type, and positive amount with at most six decimals';
  END IF;

  IF _reversal_of IS NOT NULL THEN
    SELECT * INTO v_original
    FROM public.financial_ledger_transactions
    WHERE id = _reversal_of AND organization_id = _organization_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ledger transaction to reverse was not found'; END IF;
    IF v_original.currency <> _currency THEN
      RAISE EXCEPTION 'A reversal must use the original transaction currency';
    END IF;
    IF EXISTS (
      (
        SELECT account_code, entry_type, sum(amount) AS amount
        FROM public.financial_ledger_entries
        WHERE organization_id = _organization_id AND transaction_id = _reversal_of
        GROUP BY account_code, entry_type
      )
      EXCEPT
      (
        SELECT entry->>'account_code',
          CASE entry->>'entry_type' WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
          sum((entry->>'amount')::numeric)
        FROM jsonb_array_elements(_entries) AS entry
        GROUP BY entry->>'account_code', entry->>'entry_type'
      )
    ) OR EXISTS (
      (
        SELECT entry->>'account_code',
          CASE entry->>'entry_type' WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
          sum((entry->>'amount')::numeric)
        FROM jsonb_array_elements(_entries) AS entry
        GROUP BY entry->>'account_code', entry->>'entry_type'
      )
      EXCEPT
      (
        SELECT account_code, entry_type, sum(amount) AS amount
        FROM public.financial_ledger_entries
        WHERE organization_id = _organization_id AND transaction_id = _reversal_of
        GROUP BY account_code, entry_type
      )
    ) THEN
      RAISE EXCEPTION 'Reversal entries must exactly offset the original ledger transaction';
    END IF;
  END IF;

  INSERT INTO public.financial_ledger_transactions (
    organization_id, currency, source_type, source_id, description, reversal_of, created_by
  ) VALUES (
    _organization_id, _currency, _source_type, _source_id, _description, _reversal_of, v_uid
  )
  ON CONFLICT (organization_id, source_type, source_id) WHERE source_id IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_transaction_id;

  IF v_transaction_id IS NULL THEN
    SELECT * INTO v_existing
    FROM public.financial_ledger_transactions
    WHERE organization_id = _organization_id
      AND source_type = _source_type
      AND source_id = _source_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Conflicting ledger source could not be retrieved'; END IF;
    IF v_existing.currency <> _currency
      OR v_existing.description IS DISTINCT FROM _description
      OR v_existing.reversal_of IS DISTINCT FROM _reversal_of THEN
      RAISE EXCEPTION 'Ledger source reference was reused with different transaction details';
    END IF;
    SELECT jsonb_agg(jsonb_build_object(
      'account_code', account_code, 'entry_type', entry_type,
      'amount', amount, 'description', description
    ) ORDER BY account_code, entry_type, amount, description)
    INTO v_existing_entries
    FROM public.financial_ledger_entries
    WHERE organization_id = _organization_id AND transaction_id = v_existing.id;
    SELECT jsonb_agg(jsonb_build_object(
      'account_code', entry->>'account_code',
      'entry_type', entry->>'entry_type',
      'amount', (entry->>'amount')::numeric,
      'description', entry->>'description'
    ) ORDER BY entry->>'account_code', entry->>'entry_type',
      (entry->>'amount')::numeric, entry->>'description')
    INTO v_requested_entries
    FROM jsonb_array_elements(_entries) AS entry;
    IF v_existing_entries IS DISTINCT FROM v_requested_entries THEN
      RAISE EXCEPTION 'Ledger source reference was reused with different entries';
    END IF;
    RETURN v_existing.id;
  END IF;

  INSERT INTO public.financial_ledger_entries (
    organization_id, transaction_id, account_code, entry_type, amount, description
  )
  SELECT
    _organization_id, v_transaction_id, entry->>'account_code', entry->>'entry_type',
    (entry->>'amount')::numeric, entry->>'description'
  FROM jsonb_array_elements(_entries) AS entry;
  RETURN v_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.post_financial_reconciliation_adjustment(
  _request_id uuid,
  _organization_id uuid,
  _currency text,
  _reason text,
  _entries jsonb,
  _actor_id uuid,
  _exception_id uuid DEFAULT NULL,
  _reversal_of uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.financial_reconciliation_adjustments;
  v_ledger_id uuid;
  v_journal_id uuid := gen_random_uuid();
  v_branch_name text := 'Main';
  v_debits numeric;
  v_credits numeric;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the reconciliation service may post adjustments';
  END IF;
  IF _request_id IS NULL OR _actor_id IS NULL
    OR _reason IS NULL OR length(btrim(_reason)) < 10
    OR _currency IS NULL OR _currency !~ '^[A-Z]{3}$'
    OR jsonb_typeof(_entries) IS DISTINCT FROM 'array'
    OR jsonb_array_length(_entries) < 2 THEN
    RAISE EXCEPTION 'Adjustment requires a request id, actor, reason, currency, and balanced entries';
  END IF;
  IF NOT (
    public.has_org_role(_actor_id, _organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role])
    OR public.is_platform_admin(_actor_id)
  ) THEN
    RAISE EXCEPTION 'Actor is not authorized to post financial adjustments';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_request_id::text, 0));
  SELECT * INTO v_existing
  FROM public.financial_reconciliation_adjustments
  WHERE id = _request_id;
  IF FOUND THEN
    IF v_existing.organization_id <> _organization_id
      OR v_existing.currency <> _currency
      OR v_existing.reason <> btrim(_reason)
      OR v_existing.entries <> _entries
      OR v_existing.exception_id IS DISTINCT FROM _exception_id
      OR v_existing.reversal_of IS DISTINCT FROM _reversal_of
      OR v_existing.actor_id <> _actor_id THEN
      RAISE EXCEPTION 'Adjustment request id was already used with different details';
    END IF;
    RETURN v_existing.financial_ledger_transaction_id;
  END IF;

  SELECT
    COALESCE(sum((entry->>'amount')::numeric) FILTER (WHERE entry->>'entry_type' = 'DEBIT'), 0),
    COALESCE(sum((entry->>'amount')::numeric) FILTER (WHERE entry->>'entry_type' = 'CREDIT'), 0)
  INTO v_debits, v_credits
  FROM jsonb_array_elements(_entries) AS entry;
  IF v_debits <= 0 OR v_debits <> v_credits OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_entries) AS entry
    WHERE entry->>'entry_type' NOT IN ('DEBIT', 'CREDIT')
      OR COALESCE(length(btrim(entry->>'account_code')), 0) = 0
      OR (entry->>'amount') IS NULL
      OR (entry->>'amount')::numeric <= 0
      OR (entry->>'amount')::numeric = 'NaN'::numeric
      OR round((entry->>'amount')::numeric, 2) <> (entry->>'amount')::numeric
      OR NOT EXISTS (
        SELECT 1 FROM public.financial_accounting_mappings mapping
        WHERE mapping.organization_id = _organization_id
          AND mapping.account_code = entry->>'account_code'
      )
  ) THEN
    RAISE EXCEPTION 'Adjustment lines must balance exactly, use positive cent-precision values, and have accounting mappings';
  END IF;
  IF _exception_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.financial_reconciliation_exceptions
    WHERE id = _exception_id AND organization_id = _organization_id AND status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Adjustment exception must be open and belong to this organization';
  END IF;

  v_ledger_id := public.post_financial_ledger_transaction(
    _organization_id,
    _currency,
    'RECONCILIATION_ADJUSTMENT',
    _request_id,
    btrim(_reason),
    _entries,
    _reversal_of
  );

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name,
    description, status, reversal_of, created_by
  ) VALUES (
    v_journal_id, _organization_id, current_date, 'RECONCILIATION_ADJUSTMENT',
    _request_id, v_branch_name, btrim(_reason), 'POSTED',
    (
      SELECT original_journal.id
      FROM public.financial_ledger_transactions original_ledger
      LEFT JOIN public.accounting_journals original_journal
        ON original_journal.organization_id = original_ledger.organization_id
       AND original_journal.source_type = original_ledger.source_type
       AND original_journal.source_id = original_ledger.source_id
      WHERE original_ledger.organization_id = _organization_id
        AND original_ledger.id = _reversal_of
      LIMIT 1
    ),
    _actor_id
  );

  INSERT INTO public.accounting_journal_lines (
    organization_id, journal_id, account_id, description, debit, credit
  )
  SELECT
    _organization_id,
    v_journal_id,
    mapping.accounting_account_id,
    COALESCE(entry->>'description', btrim(_reason)),
    CASE WHEN entry->>'entry_type' = 'DEBIT' THEN (entry->>'amount')::numeric ELSE 0 END,
    CASE WHEN entry->>'entry_type' = 'CREDIT' THEN (entry->>'amount')::numeric ELSE 0 END
  FROM jsonb_array_elements(_entries) AS entry
  JOIN public.financial_accounting_mappings mapping
    ON mapping.organization_id = _organization_id
   AND mapping.account_code = entry->>'account_code';

  INSERT INTO public.financial_reconciliation_adjustments (
    id, organization_id, currency, reason, entries, financial_ledger_transaction_id,
    accounting_journal_id, exception_id, reversal_of, actor_id
  ) VALUES (
    _request_id, _organization_id, _currency, btrim(_reason), _entries,
    v_ledger_id, v_journal_id, _exception_id, _reversal_of, _actor_id
  );
  RETURN v_ledger_id;
END;
$$;

REVOKE ALL ON FUNCTION public.post_financial_reconciliation_adjustment(
  uuid, uuid, text, text, jsonb, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_financial_reconciliation_adjustment(
  uuid, uuid, text, text, jsonb, uuid, uuid, uuid
) TO service_role;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'financial_reconciliation_runs',
    'financial_reconciliation_exceptions',
    'financial_accounting_mappings',
    'financial_reconciliation_adjustments'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', table_name);
  END LOOP;
END $$;

CREATE POLICY financial_reconciliation_runs_manager_read
  ON public.financial_reconciliation_runs FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY financial_reconciliation_exceptions_manager_read
  ON public.financial_reconciliation_exceptions FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY financial_accounting_mappings_manager_read
  ON public.financial_accounting_mappings FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY financial_reconciliation_adjustments_manager_read
  ON public.financial_reconciliation_adjustments FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE TRIGGER financial_accounting_mappings_updated_at
BEFORE UPDATE ON public.financial_accounting_mappings
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.financial_reconciliation_runs IS
  'Auditable manual reconciliation jobs. Provider data is reported only when obtained from a provider-authoritative source.';
COMMENT ON TABLE public.financial_reconciliation_exceptions IS
  'Idempotently maintained reconciliation issues; resolved exceptions are retained as audit history.';
COMMENT ON TABLE public.financial_accounting_mappings IS
  'Explicit organization-owned mapping from financial-ledger account codes to the actual accounting chart of accounts.';
COMMENT ON TABLE public.financial_reconciliation_adjustments IS
  'Audited, idempotent adjustments posted atomically to both the append-only financial ledger and mapped accounting journal.';

NOTIFY pgrst, 'reload schema';
