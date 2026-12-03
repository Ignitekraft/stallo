CREATE UNIQUE INDEX IF NOT EXISTS branches_organization_id_id_uidx
  ON public.branches (organization_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS orders_organization_id_id_uidx
  ON public.orders (organization_id, id);

CREATE TABLE public.financial_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_account_id text NOT NULL CHECK (length(btrim(provider_account_id)) > 0),
  account_type text NOT NULL CHECK (length(btrim(account_type)) > 0),
  account_number_masked text,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (length(btrim(status)) > 0),
  provider_metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(provider_metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, provider, provider_account_id)
);

COMMENT ON COLUMN public.financial_accounts.account_type IS
  'Provider-defined account type; does not imply a legal bank-account classification.';
COMMENT ON COLUMN public.financial_accounts.status IS
  'Provider-defined account status. Store provider values without mapping them to legal account states.';
COMMENT ON COLUMN public.financial_accounts.provider_metadata IS
  'Allowlisted non-secret provider attributes only. Never store credentials or raw provider payloads here.';

CREATE TABLE public.payment_terminals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL,
  financial_account_id uuid,
  terminal_code text NOT NULL CHECK (length(btrim(terminal_code)) > 0),
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_terminal_id text,
  provider_merchant_id text,
  qr_provider text,
  qr_identifier text,
  provider_status text,
  is_active boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, terminal_code),
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, financial_account_id)
    REFERENCES public.financial_accounts(organization_id, id) ON DELETE RESTRICT,
  CHECK ((qr_provider IS NULL) = (qr_identifier IS NULL))
);

CREATE UNIQUE INDEX payment_terminals_provider_terminal_uidx
  ON public.payment_terminals (organization_id, provider, provider_terminal_id)
  WHERE provider_terminal_id IS NOT NULL;
CREATE UNIQUE INDEX payment_terminals_qr_identifier_uidx
  ON public.payment_terminals (organization_id, qr_provider, qr_identifier)
  WHERE qr_identifier IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_payment_terminal_account()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.financial_account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.financial_accounts
    WHERE id = NEW.financial_account_id
      AND organization_id = NEW.organization_id
      AND provider = NEW.provider
  ) THEN
    RAISE EXCEPTION 'Terminal account must match the terminal provider and organization';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_terminals_account_valid
BEFORE INSERT OR UPDATE ON public.payment_terminals
FOR EACH ROW EXECUTE FUNCTION public.validate_payment_terminal_account();

COMMENT ON TABLE public.payment_terminals IS
  'Organization-owned checkout terminal and QR mapping. Provider identifiers are references, not credentials.';

CREATE TABLE public.payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_id uuid,
  order_id uuid NOT NULL,
  terminal_id uuid,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  payment_method text NOT NULL CHECK (length(btrim(payment_method)) > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  expected_amount numeric(20, 6) NOT NULL CHECK (expected_amount > 0 AND expected_amount <> 'NaN'::numeric),
  status text NOT NULL DEFAULT 'CREATED'
    CHECK (status IN ('CREATED', 'REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED')),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  provider_status text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, idempotency_key),
  FOREIGN KEY (organization_id, order_id)
    REFERENCES public.orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, terminal_id)
    REFERENCES public.payment_terminals(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX payment_intents_order_idx ON public.payment_intents (organization_id, order_id, created_at DESC);
CREATE INDEX payment_intents_provider_status_idx ON public.payment_intents (provider, status, created_at DESC);

CREATE TABLE public.payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  payment_intent_id uuid,
  order_id uuid NOT NULL,
  financial_account_id uuid,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_transaction_id text NOT NULL CHECK (length(btrim(provider_transaction_id)) > 0),
  provider_reference text,
  payment_method text NOT NULL CHECK (length(btrim(payment_method)) > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_amount numeric(20, 6) NOT NULL CHECK (gross_amount > 0 AND gross_amount <> 'NaN'::numeric),
  provider_status text NOT NULL CHECK (length(btrim(provider_status)) > 0),
  verified_at timestamptz NOT NULL,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CONSTRAINT payment_transactions_provider_transaction_uidx
    UNIQUE (organization_id, provider, provider_transaction_id),
  FOREIGN KEY (organization_id, payment_intent_id)
    REFERENCES public.payment_intents(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, order_id)
    REFERENCES public.orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, financial_account_id)
    REFERENCES public.financial_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX payment_transactions_order_idx
  ON public.payment_transactions (organization_id, order_id, created_at DESC);
CREATE INDEX payment_transactions_intent_idx
  ON public.payment_transactions (organization_id, payment_intent_id)
  WHERE payment_intent_id IS NOT NULL;
CREATE INDEX payment_transactions_reference_idx
  ON public.payment_transactions (provider, provider_reference)
  WHERE provider_reference IS NOT NULL;
CREATE INDEX payment_transactions_reconciliation_idx
  ON public.payment_transactions (organization_id, provider, currency, settled_at)
  WHERE settled_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_payment_transaction_links()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_intent public.payment_intents;
  v_account public.financial_accounts;
BEGIN
  IF NEW.payment_intent_id IS NOT NULL THEN
    SELECT * INTO v_intent
    FROM public.payment_intents
    WHERE id = NEW.payment_intent_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR NEW.order_id <> v_intent.order_id
      OR NEW.provider <> v_intent.provider
      OR NEW.payment_method <> v_intent.payment_method
      OR NEW.currency <> v_intent.currency
      OR NEW.gross_amount <> v_intent.expected_amount THEN
      RAISE EXCEPTION 'Payment transaction must match its payment intent';
    END IF;
  END IF;
  IF NEW.financial_account_id IS NOT NULL THEN
    SELECT * INTO v_account
    FROM public.financial_accounts
    WHERE id = NEW.financial_account_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND OR NEW.provider <> v_account.provider OR NEW.currency <> v_account.currency THEN
      RAISE EXCEPTION 'Payment transaction account must match its provider, organization, and currency';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_transactions_links_valid
BEFORE INSERT OR UPDATE ON public.payment_transactions
FOR EACH ROW EXECUTE FUNCTION public.validate_payment_transaction_links();

COMMENT ON COLUMN public.payment_transactions.provider_reference IS
  'Indexed for lookup but intentionally non-unique until the selected provider reference semantics are confirmed.';
COMMENT ON CONSTRAINT payment_transactions_provider_transaction_uidx
  ON public.payment_transactions IS
  'Provisional idempotency scope is organization plus provider transaction id. Confirm whether provider IDs are account-scoped before integrating a provider.';

CREATE TABLE public.provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_event_id text NOT NULL CHECK (length(btrim(provider_event_id)) > 0),
  event_type text NOT NULL CHECK (length(btrim(event_type)) > 0),
  related_transaction_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  processing_status text NOT NULL DEFAULT 'RECEIVED'
    CHECK (processing_status IN ('RECEIVED', 'VERIFIED', 'PROCESSING', 'PROCESSED', 'FAILED', 'IGNORED')),
  error_code text,
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(event_data) = 'object'),
  UNIQUE (organization_id, id),
  CONSTRAINT provider_events_provider_event_uidx
    UNIQUE (organization_id, provider, provider_event_id),
  FOREIGN KEY (organization_id, related_transaction_id)
    REFERENCES public.payment_transactions(organization_id, id) ON DELETE RESTRICT
);

COMMENT ON CONSTRAINT provider_events_provider_event_uidx
  ON public.provider_events IS
  'Confirm provider event identifier scope across merchant accounts before integrating a provider.';

CREATE INDEX provider_events_transaction_idx
  ON public.provider_events (organization_id, related_transaction_id)
  WHERE related_transaction_id IS NOT NULL;
CREATE INDEX provider_events_processing_idx
  ON public.provider_events (organization_id, processing_status, received_at);

CREATE OR REPLACE FUNCTION public.validate_provider_event_transaction_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.related_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.payment_transactions
    WHERE id = NEW.related_transaction_id
      AND organization_id = NEW.organization_id
      AND provider = NEW.provider
  ) THEN
    RAISE EXCEPTION 'Provider event and related transaction must match provider and organization';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER provider_events_transaction_link_valid
BEFORE INSERT OR UPDATE ON public.provider_events
FOR EACH ROW EXECUTE FUNCTION public.validate_provider_event_transaction_link();

COMMENT ON COLUMN public.provider_events.event_data IS
  'Store only allowlisted, minimized event attributes needed for verification and audit; never store raw secrets or unnecessary personal data.';

CREATE TABLE public.platform_fee_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  rule_version integer NOT NULL DEFAULT 1 CHECK (rule_version > 0),
  transaction_category text NOT NULL CHECK (length(btrim(transaction_category)) > 0),
  payment_method text,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_bps integer NOT NULL DEFAULT 0 CHECK (rate_bps BETWEEN 0 AND 10000),
  fixed_fee numeric(20, 6) NOT NULL DEFAULT 0 CHECK (fixed_fee >= 0 AND fixed_fee <> 'NaN'::numeric),
  minimum_fee numeric(20, 6) NOT NULL DEFAULT 0 CHECK (minimum_fee >= 0 AND minimum_fee <> 'NaN'::numeric),
  maximum_fee numeric(20, 6),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK (payment_method IS NULL OR length(btrim(payment_method)) > 0),
  CHECK (maximum_fee IS NULL OR (maximum_fee >= minimum_fee AND maximum_fee <> 'NaN'::numeric)),
  CHECK (effective_until IS NULL OR effective_until > effective_from)
);

CREATE OR REPLACE FUNCTION public.prevent_overlapping_platform_fee_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_scope text;
BEGIN
  IF NEW.status <> 'ACTIVE' THEN
    RETURN NEW;
  END IF;

  v_scope := concat_ws(
    ':',
    COALESCE(NEW.organization_id::text, 'GLOBAL'),
    NEW.transaction_category,
    COALESCE(NEW.payment_method, ''),
    NEW.currency
  );
  PERFORM pg_advisory_xact_lock(hashtext(v_scope));

  IF EXISTS (
    SELECT 1
    FROM public.platform_fee_rules existing
    WHERE existing.id IS DISTINCT FROM NEW.id
      AND existing.organization_id IS NOT DISTINCT FROM NEW.organization_id
      AND existing.transaction_category = NEW.transaction_category
      AND existing.payment_method IS NOT DISTINCT FROM NEW.payment_method
      AND existing.currency = NEW.currency
      AND existing.status = 'ACTIVE'
      AND tstzrange(existing.effective_from, existing.effective_until, '[)')
          && tstzrange(NEW.effective_from, NEW.effective_until, '[)')
  ) THEN
    RAISE EXCEPTION 'Active fee rules with the same scope cannot have overlapping effective periods';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_fee_rules_no_overlap
BEFORE INSERT OR UPDATE ON public.platform_fee_rules
FOR EACH ROW EXECUTE FUNCTION public.prevent_overlapping_platform_fee_rules();

CREATE UNIQUE INDEX platform_fee_rules_version_uidx
  ON public.platform_fee_rules (
    COALESCE(organization_id::text, 'GLOBAL'),
    transaction_category,
    COALESCE(payment_method, ''),
    currency,
    rule_version
  );
CREATE INDEX platform_fee_rules_lookup_idx
  ON public.platform_fee_rules (
    transaction_category,
    payment_method,
    currency,
    effective_from DESC
  )
  WHERE status = 'ACTIVE';

CREATE TABLE public.platform_fee_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  payment_transaction_id uuid,
  order_id uuid NOT NULL,
  transaction_category text NOT NULL CHECK (length(btrim(transaction_category)) > 0),
  platform_fee_rule_id uuid REFERENCES public.platform_fee_rules(id) ON DELETE RESTRICT,
  rule_version integer,
  rule_rate_bps integer CHECK (rule_rate_bps BETWEEN 0 AND 10000),
  rule_fixed_fee numeric(20, 6) CHECK (rule_fixed_fee >= 0 AND rule_fixed_fee <> 'NaN'::numeric),
  rule_minimum_fee numeric(20, 6) CHECK (rule_minimum_fee >= 0 AND rule_minimum_fee <> 'NaN'::numeric),
  rule_maximum_fee numeric(20, 6),
  gross_amount numeric(20, 6) NOT NULL CHECK (gross_amount > 0 AND gross_amount <> 'NaN'::numeric),
  fee_amount numeric(20, 6) NOT NULL CHECK (fee_amount >= 0 AND fee_amount <> 'NaN'::numeric),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'CALCULATED'
    CHECK (status IN ('CALCULATED', 'PENDING', 'COLLECTED', 'FAILED', 'REVERSED', 'ADJUSTED')),
  collection_method text,
  provider_fee_reference text,
  collected_at timestamptz,
  reversal_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, payment_transaction_id)
    REFERENCES public.payment_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, order_id)
    REFERENCES public.orders(organization_id, id) ON DELETE RESTRICT,
  CHECK (rule_maximum_fee IS NULL OR
         (rule_maximum_fee >= COALESCE(rule_minimum_fee, 0) AND rule_maximum_fee <> 'NaN'::numeric)),
  CHECK ((platform_fee_rule_id IS NULL AND rule_version IS NULL AND rule_rate_bps IS NULL
          AND rule_fixed_fee IS NULL AND rule_minimum_fee IS NULL AND rule_maximum_fee IS NULL) OR
         (platform_fee_rule_id IS NOT NULL AND rule_version IS NOT NULL AND rule_rate_bps IS NOT NULL
          AND rule_fixed_fee IS NOT NULL AND rule_minimum_fee IS NOT NULL)),
  CHECK (status <> 'COLLECTED' OR collected_at IS NOT NULL),
  CHECK (status <> 'REVERSED' OR reversal_reference IS NOT NULL)
);

CREATE INDEX platform_fee_transactions_order_idx
  ON public.platform_fee_transactions (organization_id, order_id, created_at DESC);
CREATE INDEX platform_fee_transactions_payment_idx
  ON public.platform_fee_transactions (organization_id, payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;
CREATE INDEX platform_fee_transactions_status_idx
  ON public.platform_fee_transactions (organization_id, status, created_at DESC);

COMMENT ON TABLE public.platform_fee_transactions IS
  'Fee amount is the six-decimal rounded sum of gross times rate_bps plus fixed_fee, clamped to the snapshotted minimum and maximum. Provider-specific currency minor-unit rounding remains to be confirmed.';

CREATE OR REPLACE FUNCTION public.validate_platform_fee_rule_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rule public.platform_fee_rules;
  v_payment_transaction public.payment_transactions;
  v_calculated_fee numeric;
BEGIN
  IF NEW.platform_fee_rule_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_rule
  FROM public.platform_fee_rules
  WHERE id = NEW.platform_fee_rule_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform fee rule not found';
  END IF;
  IF v_rule.organization_id IS NOT NULL
    AND v_rule.organization_id <> NEW.organization_id THEN
    RAISE EXCEPTION 'Platform fee rule belongs to a different organization';
  END IF;
  IF v_rule.currency <> NEW.currency THEN
    RAISE EXCEPTION 'Platform fee rule currency must match the fee transaction';
  END IF;
  IF v_rule.transaction_category <> NEW.transaction_category THEN
    RAISE EXCEPTION 'Platform fee rule category must match the fee transaction';
  END IF;
  IF v_rule.payment_method IS NOT NULL THEN
    IF NEW.payment_transaction_id IS NULL THEN
      RAISE EXCEPTION 'A payment-method-specific fee rule requires a payment transaction';
    END IF;
    SELECT * INTO v_payment_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND OR v_payment_transaction.payment_method <> v_rule.payment_method THEN
      RAISE EXCEPTION 'Platform fee rule payment method does not match the payment transaction';
    END IF;
  END IF;

  IF NEW.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_payment_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR v_payment_transaction.order_id <> NEW.order_id
      OR v_payment_transaction.currency <> NEW.currency
      OR v_payment_transaction.gross_amount <> NEW.gross_amount THEN
      RAISE EXCEPTION 'Fee transaction must match its payment transaction amount, currency, and order';
    END IF;
  END IF;
  IF COALESCE(v_payment_transaction.verified_at, NEW.created_at) < v_rule.effective_from
    OR (
      v_rule.effective_until IS NOT NULL
      AND COALESCE(v_payment_transaction.verified_at, NEW.created_at) >= v_rule.effective_until
    ) THEN
    RAISE EXCEPTION 'Platform fee rule was not effective when the payment was verified';
  END IF;
  v_calculated_fee := GREATEST(
    v_rule.minimum_fee,
    ROUND(NEW.gross_amount * v_rule.rate_bps / 10000 + v_rule.fixed_fee, 6)
  );
  IF v_rule.maximum_fee IS NOT NULL THEN
    v_calculated_fee := LEAST(v_calculated_fee, v_rule.maximum_fee);
  END IF;
  IF NEW.fee_amount <> v_calculated_fee THEN
    RAISE EXCEPTION 'Fee amount does not match the selected fee rule and six-decimal precision';
  END IF;
  IF (NEW.rule_version IS NOT NULL AND NEW.rule_version <> v_rule.rule_version)
    OR (NEW.rule_rate_bps IS NOT NULL AND NEW.rule_rate_bps <> v_rule.rate_bps)
    OR (NEW.rule_fixed_fee IS NOT NULL AND NEW.rule_fixed_fee <> v_rule.fixed_fee)
    OR (NEW.rule_minimum_fee IS NOT NULL AND NEW.rule_minimum_fee <> v_rule.minimum_fee)
    OR (NEW.rule_maximum_fee IS NOT NULL AND NEW.rule_maximum_fee <> v_rule.maximum_fee) THEN
    RAISE EXCEPTION 'Fee rule snapshot does not match the selected rule version';
  END IF;

  NEW.rule_version := v_rule.rule_version;
  NEW.rule_rate_bps := v_rule.rate_bps;
  NEW.rule_fixed_fee := v_rule.fixed_fee;
  NEW.rule_minimum_fee := v_rule.minimum_fee;
  NEW.rule_maximum_fee := v_rule.maximum_fee;
  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_fee_rule_snapshot
BEFORE INSERT ON public.platform_fee_transactions
FOR EACH ROW EXECUTE FUNCTION public.validate_platform_fee_rule_snapshot();

CREATE TABLE public.settlement_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  provider_settlement_id text NOT NULL CHECK (length(btrim(provider_settlement_id)) > 0),
  financial_account_id uuid,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_amount numeric(20, 6) NOT NULL CHECK (gross_amount > 0 AND gross_amount <> 'NaN'::numeric),
  provider_fees numeric(20, 6) NOT NULL DEFAULT 0 CHECK (provider_fees >= 0 AND provider_fees <> 'NaN'::numeric),
  platform_fees numeric(20, 6) NOT NULL DEFAULT 0 CHECK (platform_fees >= 0 AND platform_fees <> 'NaN'::numeric),
  net_amount numeric(20, 6) NOT NULL CHECK (net_amount <> 'NaN'::numeric),
  status text NOT NULL DEFAULT 'REPORTED'
    CHECK (status IN ('REPORTED', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSED')),
  settled_at timestamptz,
  source_reference text,
  reported_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CONSTRAINT settlement_records_provider_settlement_uidx
    UNIQUE (organization_id, provider, provider_settlement_id),
  FOREIGN KEY (organization_id, financial_account_id)
    REFERENCES public.financial_accounts(organization_id, id) ON DELETE RESTRICT,
  CHECK (net_amount = gross_amount - provider_fees - platform_fees),
  CHECK (status <> 'SETTLED' OR settled_at IS NOT NULL)
);

COMMENT ON CONSTRAINT settlement_records_provider_settlement_uidx
  ON public.settlement_records IS
  'Confirm settlement identifier scope across provider merchant accounts before integrating a provider.';

CREATE INDEX settlement_records_reconciliation_idx
  ON public.settlement_records (organization_id, provider, currency, status, settled_at);

CREATE OR REPLACE FUNCTION public.validate_settlement_record_account()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.financial_account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.financial_accounts
    WHERE id = NEW.financial_account_id
      AND organization_id = NEW.organization_id
      AND provider = NEW.provider
      AND currency = NEW.currency
  ) THEN
    RAISE EXCEPTION 'Settlement account must match provider, organization, and currency';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER settlement_records_account_valid
BEFORE INSERT OR UPDATE ON public.settlement_records
FOR EACH ROW EXECUTE FUNCTION public.validate_settlement_record_account();

COMMENT ON TABLE public.settlement_records IS
  'Persist only settlement evidence reported by the provider or another authoritative source; a payment event alone is not settlement evidence.';

CREATE TABLE public.settlement_record_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  settlement_record_id uuid NOT NULL,
  payment_transaction_id uuid,
  provider_transaction_id text NOT NULL CHECK (length(btrim(provider_transaction_id)) > 0),
  gross_amount numeric(20, 6) NOT NULL CHECK (gross_amount > 0 AND gross_amount <> 'NaN'::numeric),
  provider_fees numeric(20, 6) NOT NULL DEFAULT 0 CHECK (provider_fees >= 0 AND provider_fees <> 'NaN'::numeric),
  platform_fees numeric(20, 6) NOT NULL DEFAULT 0 CHECK (platform_fees >= 0 AND platform_fees <> 'NaN'::numeric),
  net_amount numeric(20, 6) NOT NULL CHECK (net_amount <> 'NaN'::numeric),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, settlement_record_id)
    REFERENCES public.settlement_records(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_transaction_id)
    REFERENCES public.payment_transactions(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, settlement_record_id, provider_transaction_id)
);

CREATE INDEX settlement_record_items_transaction_idx
  ON public.settlement_record_items (organization_id, payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;
CREATE INDEX settlement_record_items_provider_tx_idx
  ON public.settlement_record_items (organization_id, provider_transaction_id);

CREATE OR REPLACE FUNCTION public.validate_settlement_record_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_settlement public.settlement_records;
  v_transaction public.payment_transactions;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM 1
    FROM public.settlement_records
    WHERE id = OLD.settlement_record_id
      AND organization_id = OLD.organization_id
    FOR UPDATE;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.settlement_record_id IS DISTINCT FROM OLD.settlement_record_id
  ) THEN
    RAISE EXCEPTION 'Settlement item ownership and record association are immutable';
  END IF;

  SELECT * INTO v_settlement
  FROM public.settlement_records
  WHERE id = NEW.settlement_record_id
    AND organization_id = NEW.organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Settlement record item must belong to an existing settlement record';
  END IF;
  IF NEW.net_amount <> NEW.gross_amount - NEW.provider_fees - NEW.platform_fees THEN
    RAISE EXCEPTION 'Settlement item net amount must equal gross less provider and platform fees';
  END IF;

  IF NEW.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR v_transaction.provider <> v_settlement.provider
      OR v_transaction.currency <> v_settlement.currency
      OR v_transaction.provider_transaction_id <> NEW.provider_transaction_id
      OR v_transaction.gross_amount <> NEW.gross_amount
      OR (
        v_settlement.financial_account_id IS NOT NULL
        AND v_transaction.financial_account_id IS DISTINCT FROM v_settlement.financial_account_id
      ) THEN
      RAISE EXCEPTION 'Settlement item must match its provider transaction and settlement account';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER settlement_record_items_valid
BEFORE INSERT OR UPDATE OR DELETE ON public.settlement_record_items
FOR EACH ROW EXECUTE FUNCTION public.validate_settlement_record_item();

CREATE OR REPLACE FUNCTION public.enforce_settlement_record_totals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_record_id uuid;
  v_organization_id uuid;
  v_record public.settlement_records;
  v_item_count bigint;
  v_gross numeric;
  v_provider_fees numeric;
  v_platform_fees numeric;
  v_net numeric;
BEGIN
  IF TG_TABLE_NAME = 'settlement_records' THEN
    v_record_id := NEW.id;
    v_organization_id := NEW.organization_id;
  ELSIF TG_OP = 'DELETE' THEN
    v_record_id := OLD.settlement_record_id;
    v_organization_id := OLD.organization_id;
  ELSE
    v_record_id := NEW.settlement_record_id;
    v_organization_id := NEW.organization_id;
  END IF;

  SELECT * INTO v_record
  FROM public.settlement_records
  WHERE id = v_record_id
    AND organization_id = v_organization_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    count(*),
    COALESCE(sum(gross_amount), 0),
    COALESCE(sum(provider_fees), 0),
    COALESCE(sum(platform_fees), 0),
    COALESCE(sum(net_amount), 0)
  INTO v_item_count, v_gross, v_provider_fees, v_platform_fees, v_net
  FROM public.settlement_record_items
  WHERE settlement_record_id = v_record_id
    AND organization_id = v_organization_id;

  IF v_item_count > 0 AND (
    v_record.gross_amount <> v_gross
    OR v_record.provider_fees <> v_provider_fees
    OR v_record.platform_fees <> v_platform_fees
    OR v_record.net_amount <> v_net
  ) THEN
    RAISE EXCEPTION 'Settlement record totals must match its transaction items';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER settlement_record_totals_match_items
AFTER INSERT OR UPDATE ON public.settlement_records
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_record_totals();

CREATE CONSTRAINT TRIGGER settlement_record_items_match_totals
AFTER INSERT OR UPDATE OR DELETE ON public.settlement_record_items
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.enforce_settlement_record_totals();

CREATE TABLE public.financial_ledger_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source_type text NOT NULL CHECK (length(btrim(source_type)) > 0),
  source_id uuid,
  description text,
  reversal_of uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, reversal_of)
    REFERENCES public.financial_ledger_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX financial_ledger_source_uidx
  ON public.financial_ledger_transactions (organization_id, source_type, source_id)
  WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX financial_ledger_reversal_uidx
  ON public.financial_ledger_transactions (organization_id, reversal_of)
  WHERE reversal_of IS NOT NULL;
CREATE INDEX financial_ledger_source_idx
  ON public.financial_ledger_transactions (organization_id, source_type, source_id);

CREATE TABLE public.financial_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  transaction_id uuid NOT NULL,
  account_code text NOT NULL CHECK (length(btrim(account_code)) > 0),
  entry_type text NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
  amount numeric(20, 6) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, transaction_id)
    REFERENCES public.financial_ledger_transactions(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX financial_ledger_entries_transaction_idx
  ON public.financial_ledger_entries (organization_id, transaction_id);
CREATE INDEX financial_ledger_entries_account_idx
  ON public.financial_ledger_entries (organization_id, account_code, created_at DESC);

COMMENT ON TABLE public.financial_ledger_entries IS
  'Append-only exact-decimal ledger lines. Amounts use numeric(20,6); binary floating-point currency calculations are not used.';

CREATE OR REPLACE FUNCTION public.enforce_balanced_financial_ledger_transaction()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_transaction_id uuid;
  v_organization_id uuid;
  v_entry_count bigint;
  v_debits numeric;
  v_credits numeric;
BEGIN
  IF TG_TABLE_NAME = 'financial_ledger_transactions' THEN
    v_transaction_id := NEW.id;
    v_organization_id := NEW.organization_id;
  ELSE
    v_transaction_id := NEW.transaction_id;
    v_organization_id := NEW.organization_id;
  END IF;

  SELECT
    count(*),
    COALESCE(sum(amount) FILTER (WHERE entry_type = 'DEBIT'), 0),
    COALESCE(sum(amount) FILTER (WHERE entry_type = 'CREDIT'), 0)
  INTO v_entry_count, v_debits, v_credits
  FROM public.financial_ledger_entries
  WHERE organization_id = v_organization_id
    AND transaction_id = v_transaction_id;

  IF v_entry_count < 2 OR v_debits <> v_credits THEN
    RAISE EXCEPTION 'Financial ledger transaction % must contain at least two balanced entries', v_transaction_id;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER financial_ledger_transaction_must_balance
AFTER INSERT ON public.financial_ledger_transactions
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.enforce_balanced_financial_ledger_transaction();

CREATE CONSTRAINT TRIGGER financial_ledger_entries_must_balance
AFTER INSERT ON public.financial_ledger_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.enforce_balanced_financial_ledger_transaction();

CREATE OR REPLACE FUNCTION public.reject_financial_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Financial ledger records are append-only; post a reversal or adjustment instead';
END;
$$;

CREATE TRIGGER financial_ledger_transactions_append_only
BEFORE UPDATE OR DELETE ON public.financial_ledger_transactions
FOR EACH ROW EXECUTE FUNCTION public.reject_financial_ledger_mutation();

CREATE TRIGGER financial_ledger_entries_append_only
BEFORE UPDATE OR DELETE ON public.financial_ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.reject_financial_ledger_mutation();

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
  v_entry_count integer;
  v_debits numeric;
  v_credits numeric;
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
  IF _source_type IS NULL OR length(btrim(_source_type)) = 0 THEN
    RAISE EXCEPTION 'Source type is required';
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
  ) THEN
    RAISE EXCEPTION 'Each ledger entry requires an account code, valid entry type, and positive amount';
  END IF;

  IF _reversal_of IS NOT NULL THEN
    SELECT * INTO v_original
    FROM public.financial_ledger_transactions
    WHERE id = _reversal_of
      AND organization_id = _organization_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ledger transaction to reverse was not found';
    END IF;
    IF v_original.currency <> _currency THEN
      RAISE EXCEPTION 'A reversal must use the original transaction currency';
    END IF;
    IF EXISTS (
      (
        SELECT account_code, entry_type, sum(amount) AS amount
        FROM public.financial_ledger_entries
        WHERE organization_id = _organization_id
          AND transaction_id = _reversal_of
        GROUP BY account_code, entry_type
      )
      EXCEPT
      (
        SELECT
          entry->>'account_code',
          CASE entry->>'entry_type' WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
          sum((entry->>'amount')::numeric)
        FROM jsonb_array_elements(_entries) AS entry
        GROUP BY entry->>'account_code', entry->>'entry_type'
      )
    ) OR EXISTS (
      (
        SELECT
          entry->>'account_code',
          CASE entry->>'entry_type' WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
          sum((entry->>'amount')::numeric)
        FROM jsonb_array_elements(_entries) AS entry
        GROUP BY entry->>'account_code', entry->>'entry_type'
      )
      EXCEPT
      (
        SELECT account_code, entry_type, sum(amount) AS amount
        FROM public.financial_ledger_entries
        WHERE organization_id = _organization_id
          AND transaction_id = _reversal_of
        GROUP BY account_code, entry_type
      )
    ) THEN
      RAISE EXCEPTION 'Reversal entries must exactly offset the original ledger transaction';
    END IF;
  END IF;

  INSERT INTO public.financial_ledger_transactions (
    organization_id,
    currency,
    source_type,
    source_id,
    description,
    reversal_of,
    created_by
  ) VALUES (
    _organization_id,
    _currency,
    _source_type,
    _source_id,
    _description,
    _reversal_of,
    v_uid
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.financial_ledger_entries (
    organization_id,
    transaction_id,
    account_code,
    entry_type,
    amount,
    description
  )
  SELECT
    _organization_id,
    v_transaction_id,
    entry->>'account_code',
    entry->>'entry_type',
    (entry->>'amount')::numeric,
    entry->>'description'
  FROM jsonb_array_elements(_entries) AS entry;

  RETURN v_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_payment_intent(
  _order_id uuid,
  _provider text,
  _payment_method text,
  _idempotency_key text,
  _expires_at timestamptz DEFAULT NULL,
  _terminal_id uuid DEFAULT NULL
)
RETURNS public.payment_intents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order public.orders;
  v_currency text;
  v_branch_id uuid;
  v_terminal_branch_id uuid;
  v_terminal_provider text;
  v_items_subtotal numeric;
  v_intent public.payment_intents;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role'
    AND (
      v_uid IS NULL
      OR NOT public.has_org_role(
        v_uid,
        v_order.organization_id,
        ARRAY['owner'::public.app_role, 'manager'::public.app_role, 'cashier'::public.app_role]::public.app_role[]
      )
    ) THEN
    RAISE EXCEPTION 'Not authorized to create payment intents for this order';
  END IF;
  IF _provider IS NULL OR length(btrim(_provider)) = 0
    OR _payment_method IS NULL OR length(btrim(_payment_method)) = 0
    OR _idempotency_key IS NULL OR length(btrim(_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'Provider, payment method, and idempotency key are required';
  END IF;
  SELECT upper(currency)
  INTO v_currency
  FROM public.organization_settings
  WHERE organization_id = v_order.organization_id;
  v_currency := COALESCE(v_currency, 'NGN');
  IF v_currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'Organization currency must be a three-letter uppercase code';
  END IF;

  SELECT id INTO v_branch_id
  FROM public.branches
  WHERE organization_id = v_order.organization_id
    AND name = v_order.branch_name
  LIMIT 1;

  SELECT * INTO v_intent
  FROM public.payment_intents
  WHERE organization_id = v_order.organization_id
    AND idempotency_key = btrim(_idempotency_key)
  FOR UPDATE;
  IF FOUND THEN
    IF v_intent.order_id <> v_order.id
      OR v_intent.provider <> btrim(_provider)
      OR v_intent.payment_method <> btrim(_payment_method)
      OR v_intent.currency <> v_currency
      OR v_intent.expected_amount <> v_order.total_amount
      OR v_intent.terminal_id IS DISTINCT FROM _terminal_id
      OR v_intent.expires_at IS DISTINCT FROM _expires_at THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different payment intent';
    END IF;
    RETURN v_intent;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items WHERE order_id = v_order.id
  ) THEN
    RAISE EXCEPTION 'Cannot create a payment intent for an order without items';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = v_order.id
      AND (
        oi.organization_id IS DISTINCT FROM v_order.organization_id
        OR p.organization_id IS DISTINCT FROM v_order.organization_id
        OR oi.quantity <= 0
        OR oi.unit_price IS DISTINCT FROM p.base_price
        OR ROUND(oi.subtotal, 2) IS DISTINCT FROM ROUND(oi.quantity * oi.unit_price, 2)
      )
  ) THEN
    RAISE EXCEPTION 'Order items must have valid quantities, prices, and organization ownership';
  END IF;
  SELECT COALESCE(SUM(ROUND(oi.quantity * oi.unit_price, 2)), 0)
  INTO v_items_subtotal
  FROM public.order_items oi
  WHERE oi.order_id = v_order.id;
  IF ROUND(COALESCE(v_order.subtotal, 0), 2) IS DISTINCT FROM ROUND(v_items_subtotal, 2)
    OR ROUND(COALESCE(v_order.total_amount, 0), 2) IS DISTINCT FROM
      GREATEST(0, ROUND(
        COALESCE(v_order.subtotal, 0) + COALESCE(v_order.tax, 0) - COALESCE(v_order.discount, 0),
        2
      )) THEN
    RAISE EXCEPTION 'Order totals do not match the order items';
  END IF;

  IF v_order.status <> 'PENDING' OR v_order.is_parked OR v_order.total_amount <= 0 THEN
    RAISE EXCEPTION 'Only active pending orders with a positive total can have payment intents';
  END IF;
  IF upper(btrim(_payment_method)) = 'CREDIT' THEN
    RAISE EXCEPTION 'Credit sales do not use provider payment intents';
  END IF;
  IF v_order.total_amount <> trunc(v_order.total_amount, 6) THEN
    RAISE EXCEPTION 'Order total exceeds the supported exact monetary precision';
  END IF;
  IF _expires_at IS NOT NULL AND _expires_at <= now() THEN
    RAISE EXCEPTION 'Payment intent expiry must be in the future';
  END IF;

  IF _terminal_id IS NOT NULL THEN
    SELECT branch_id, provider
    INTO v_terminal_branch_id, v_terminal_provider
    FROM public.payment_terminals
    WHERE id = _terminal_id
      AND organization_id = v_order.organization_id
      AND is_active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Terminal is not active or does not belong to the order organization';
    END IF;
    IF v_terminal_branch_id IS DISTINCT FROM v_branch_id THEN
      RAISE EXCEPTION 'Terminal branch must match the order branch';
    END IF;
    IF v_terminal_provider <> btrim(_provider) THEN
      RAISE EXCEPTION 'Payment provider must match the selected terminal';
    END IF;
  END IF;

  INSERT INTO public.payment_intents (
    organization_id,
    branch_id,
    order_id,
    terminal_id,
    provider,
    payment_method,
    currency,
    expected_amount,
    idempotency_key,
    expires_at
  ) VALUES (
    v_order.organization_id,
    v_branch_id,
    v_order.id,
    _terminal_id,
    btrim(_provider),
    btrim(_payment_method),
    v_currency,
    v_order.total_amount,
    btrim(_idempotency_key),
    _expires_at
  )
  ON CONFLICT (organization_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_intent;

  IF NOT FOUND THEN
    SELECT * INTO v_intent
    FROM public.payment_intents
    WHERE organization_id = v_order.organization_id
      AND idempotency_key = btrim(_idempotency_key)
    FOR UPDATE;
    IF v_intent.order_id <> v_order.id
      OR v_intent.provider <> btrim(_provider)
      OR v_intent.payment_method <> btrim(_payment_method)
      OR v_intent.currency <> v_currency
      OR v_intent.expected_amount <> v_order.total_amount
      OR v_intent.terminal_id IS DISTINCT FROM _terminal_id
      OR v_intent.expires_at IS DISTINCT FROM _expires_at THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different payment intent';
    END IF;
  END IF;

  RETURN v_intent;
END;
$$;

REVOKE ALL ON FUNCTION public.create_payment_intent(uuid, text, text, text, timestamptz, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_payment_intent(uuid, text, text, text, timestamptz, uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_verified_payment_transaction(
  _payment_intent_id uuid,
  _provider_transaction_id text,
  _provider_status text,
  _verified_success boolean,
  _provider_reference text DEFAULT NULL,
  _financial_account_id uuid DEFAULT NULL,
  _verified_at timestamptz DEFAULT now()
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_intent public.payment_intents;
  v_order public.orders;
  v_transaction public.payment_transactions;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only a trusted server-side verifier may record provider transactions';
  END IF;

  SELECT * INTO v_intent
  FROM public.payment_intents
  WHERE id = _payment_intent_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment intent not found';
  END IF;
  IF _provider_transaction_id IS NULL OR length(btrim(_provider_transaction_id)) = 0
    OR _provider_status IS NULL OR length(btrim(_provider_status)) = 0
    OR _verified_at IS NULL THEN
    RAISE EXCEPTION 'Verified provider transaction identifiers, status, and timestamp are required';
  END IF;
  IF _verified_success IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Only provider-verified successful payments may be recorded';
  END IF;

  SELECT * INTO v_transaction
  FROM public.payment_transactions
  WHERE organization_id = v_intent.organization_id
    AND provider = v_intent.provider
    AND provider_transaction_id = btrim(_provider_transaction_id)
  FOR UPDATE;
  IF FOUND THEN
    IF v_transaction.payment_intent_id <> v_intent.id
      OR v_transaction.order_id <> v_intent.order_id
      OR v_transaction.currency <> v_intent.currency
      OR v_transaction.gross_amount <> v_intent.expected_amount
      OR v_transaction.payment_method <> v_intent.payment_method
      OR v_transaction.financial_account_id IS DISTINCT FROM _financial_account_id
      OR v_transaction.provider_reference IS DISTINCT FROM NULLIF(btrim(_provider_reference), '') THEN
      RAISE EXCEPTION 'Provider transaction identifier is already associated with different payment data';
    END IF;
    RETURN v_transaction;
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = v_intent.order_id
    AND organization_id = v_intent.organization_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'PENDING' OR v_order.is_parked THEN
    RAISE EXCEPTION 'Payment intent order is no longer available for checkout';
  END IF;
  IF v_order.total_amount <> v_intent.expected_amount THEN
    RAISE EXCEPTION 'Payment intent amount no longer matches the authoritative order total';
  END IF;

  IF _financial_account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.financial_accounts
    WHERE id = _financial_account_id
      AND organization_id = v_intent.organization_id
      AND provider = v_intent.provider
      AND currency = v_intent.currency
  ) THEN
    RAISE EXCEPTION 'Financial account must match the payment provider, organization, and currency';
  END IF;
  IF v_intent.terminal_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.payment_terminals
    WHERE id = v_intent.terminal_id
      AND organization_id = v_intent.organization_id
      AND financial_account_id IS NOT DISTINCT FROM _financial_account_id
  ) THEN
    RAISE EXCEPTION 'Payment account must match the account mapped to the selected terminal';
  END IF;

  INSERT INTO public.payment_transactions (
    organization_id,
    payment_intent_id,
    order_id,
    financial_account_id,
    provider,
    provider_transaction_id,
    provider_reference,
    payment_method,
    currency,
    gross_amount,
    provider_status,
    verified_at
  ) VALUES (
    v_intent.organization_id,
    v_intent.id,
    v_intent.order_id,
    _financial_account_id,
    v_intent.provider,
    btrim(_provider_transaction_id),
    NULLIF(btrim(_provider_reference), ''),
    v_intent.payment_method,
    v_intent.currency,
    v_intent.expected_amount,
    btrim(_provider_status),
    _verified_at
  )
  RETURNING * INTO v_transaction;

  PERFORM public.checkout_order(v_order.id, v_intent.payment_method);

  UPDATE public.payment_intents
  SET status = 'SUCCEEDED',
      provider_status = v_transaction.provider_status
  WHERE id = v_intent.id;

  RETURN v_transaction;
END;
$$;

REVOKE ALL ON FUNCTION public.record_verified_payment_transaction(
  uuid, text, text, boolean, text, uuid, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_verified_payment_transaction(
  uuid, text, text, boolean, text, uuid, timestamptz
) TO service_role;

REVOKE ALL ON FUNCTION public.post_financial_ledger_transaction(
  uuid, text, text, uuid, text, jsonb, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_financial_ledger_transaction(
  uuid, text, text, uuid, text, jsonb, uuid
) TO authenticated, service_role;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'financial_accounts',
    'payment_terminals',
    'payment_intents',
    'payment_transactions',
    'provider_events',
    'platform_fee_rules',
    'platform_fee_transactions',
    'settlement_records',
    'settlement_record_items',
    'financial_ledger_transactions',
    'financial_ledger_entries'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', table_name);
  END LOOP;
END $$;

GRANT INSERT, UPDATE, DELETE ON TABLE public.payment_terminals TO authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.platform_fee_rules TO authenticated;

CREATE POLICY financial_accounts_org_read ON public.financial_accounts
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY payment_terminals_org_read ON public.payment_terminals
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY payment_terminals_manager_manage ON public.payment_terminals
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY payment_intents_org_read ON public.payment_intents
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY payment_transactions_org_read ON public.payment_transactions
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY provider_events_manager_read ON public.provider_events
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY platform_fee_rules_read ON public.platform_fee_rules
  FOR SELECT TO authenticated
  USING (
    organization_id IS NULL
    OR public.is_org_member(auth.uid(), organization_id)
  );

CREATE POLICY platform_fee_rules_manager_manage ON public.platform_fee_rules
  FOR ALL TO authenticated
  USING (
    organization_id IS NOT NULL
    AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
  )
  WITH CHECK (
    organization_id IS NOT NULL
    AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
  );

CREATE POLICY platform_fee_transactions_manager_read ON public.platform_fee_transactions
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY settlement_records_manager_read ON public.settlement_records
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY settlement_record_items_manager_read ON public.settlement_record_items
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY financial_ledger_transactions_manager_read ON public.financial_ledger_transactions
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY financial_ledger_entries_manager_read ON public.financial_ledger_entries
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE TRIGGER financial_accounts_updated_at
BEFORE UPDATE ON public.financial_accounts
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER payment_terminals_updated_at
BEFORE UPDATE ON public.payment_terminals
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER payment_intents_updated_at
BEFORE UPDATE ON public.payment_intents
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER platform_fee_rules_updated_at
BEFORE UPDATE ON public.platform_fee_rules
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER platform_fee_transactions_updated_at
BEFORE UPDATE ON public.platform_fee_transactions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

NOTIFY pgrst, 'reload schema';
