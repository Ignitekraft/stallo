CREATE TABLE public.accounting_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  closed_by uuid,
  closed_at timestamptz,
  UNIQUE (organization_id, period_start),
  CHECK (period_start = date_trunc('month', period_start)::date),
  CHECK (period_end = (period_start + interval '1 month - 1 day')::date),
  CHECK (
    (status = 'OPEN' AND closed_by IS NULL AND closed_at IS NULL)
    OR (status = 'CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL)
  )
);

CREATE TABLE public.accounting_period_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.accounting_periods(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('CLOSED', 'REOPENED')),
  reason text NOT NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_accounting_periods_org_start
  ON public.accounting_periods(organization_id, period_start DESC);
CREATE INDEX idx_accounting_period_events_period
  ON public.accounting_period_events(organization_id, period_id, created_at DESC);

ALTER TABLE public.accounting_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_period_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "managers read accounting periods" ON public.accounting_periods
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "managers read accounting period events" ON public.accounting_period_events
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE OR REPLACE FUNCTION public.manage_accounting_period(
  _period_start date,
  _action text,
  _reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_period public.accounting_periods;
  v_period_end date;
  v_action text := upper(btrim(_action));
  v_reason text := btrim(COALESCE(_reason, ''));
BEGIN
  IF v_org IS NULL OR v_uid IS NULL OR NOT public.has_org_role(
    v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]
  ) THEN
    RAISE EXCEPTION 'Only organization owners and managers can manage accounting periods';
  END IF;
  IF _period_start IS NULL OR _period_start <> date_trunc('month', _period_start)::date THEN
    RAISE EXCEPTION 'Choose the first day of an accounting month';
  END IF;
  IF v_action IS NULL OR v_action NOT IN ('CLOSE', 'REOPEN') THEN
    RAISE EXCEPTION 'Choose whether to close or reopen the accounting period';
  END IF;
  IF length(v_reason) < 10 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Enter a reason between 10 and 500 characters';
  END IF;

  v_period_end := (_period_start + interval '1 month - 1 day')::date;
  IF v_action = 'CLOSE' AND v_period_end >= current_date THEN
    RAISE EXCEPTION 'An accounting period can only be closed after its final day';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_org::text), hashtext(to_char(_period_start, 'YYYY-MM')));
  SELECT * INTO v_period FROM public.accounting_periods
  WHERE organization_id = v_org AND period_start = _period_start
  FOR UPDATE;

  IF v_action = 'CLOSE' THEN
    IF FOUND AND v_period.status = 'CLOSED' THEN
      RAISE EXCEPTION 'This accounting period is already closed';
    END IF;
    IF NOT FOUND THEN
      INSERT INTO public.accounting_periods (organization_id, period_start, period_end)
      VALUES (v_org, _period_start, v_period_end)
      RETURNING * INTO v_period;
    END IF;
    UPDATE public.accounting_periods
    SET status = 'CLOSED', closed_by = v_uid, closed_at = now()
    WHERE id = v_period.id
    RETURNING * INTO v_period;
    INSERT INTO public.accounting_period_events (organization_id, period_id, event_type, reason, actor_id)
    VALUES (v_org, v_period.id, 'CLOSED', v_reason, v_uid);
  ELSE
    IF NOT FOUND OR v_period.status <> 'CLOSED' THEN
      RAISE EXCEPTION 'This accounting period is not closed';
    END IF;
    UPDATE public.accounting_periods
    SET status = 'OPEN', closed_by = NULL, closed_at = NULL
    WHERE id = v_period.id
    RETURNING * INTO v_period;
    INSERT INTO public.accounting_period_events (organization_id, period_id, event_type, reason, actor_id)
    VALUES (v_org, v_period.id, 'REOPENED', v_reason, v_uid);
  END IF;

  RETURN v_period.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.manage_accounting_period(date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manage_accounting_period(date, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_open_accounting_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_date date;
  v_journal_id uuid;
  v_old_org uuid;
  v_old_date date;
BEGIN
  IF TG_TABLE_NAME = 'accounting_journal_lines' THEN
    IF TG_OP <> 'INSERT' THEN
      v_journal_id := OLD.journal_id;
      SELECT organization_id, entry_date INTO v_old_org, v_old_date
      FROM public.accounting_journals WHERE id = v_journal_id;
      PERFORM pg_advisory_xact_lock(hashtext(v_old_org::text), hashtext(to_char(v_old_date, 'YYYY-MM')));
      IF EXISTS (
        SELECT 1 FROM public.accounting_periods
        WHERE organization_id = v_old_org AND period_start = date_trunc('month', v_old_date)::date AND status = 'CLOSED'
      ) THEN
        RAISE EXCEPTION 'Accounting period % is closed; reopen it before changing journal lines', to_char(v_old_date, 'YYYY-MM');
      END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      v_journal_id := NEW.journal_id;
      SELECT organization_id, entry_date INTO v_org, v_date
      FROM public.accounting_journals WHERE id = v_journal_id;
      PERFORM pg_advisory_xact_lock(hashtext(v_org::text), hashtext(to_char(v_date, 'YYYY-MM')));
      IF EXISTS (
        SELECT 1 FROM public.accounting_periods
        WHERE organization_id = v_org AND period_start = date_trunc('month', v_date)::date AND status = 'CLOSED'
      ) THEN
        RAISE EXCEPTION 'Accounting period % is closed; reopen it before changing journal lines', to_char(v_date, 'YYYY-MM');
      END IF;
    END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      PERFORM pg_advisory_xact_lock(hashtext(OLD.organization_id::text), hashtext(to_char(OLD.entry_date, 'YYYY-MM')));
      IF EXISTS (
        SELECT 1 FROM public.accounting_periods
        WHERE organization_id = OLD.organization_id
          AND period_start = date_trunc('month', OLD.entry_date)::date AND status = 'CLOSED'
      ) THEN
        RAISE EXCEPTION 'Accounting period % is closed; reopen it before changing journal entries', to_char(OLD.entry_date, 'YYYY-MM');
      END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM pg_advisory_xact_lock(hashtext(NEW.organization_id::text), hashtext(to_char(NEW.entry_date, 'YYYY-MM')));
      IF EXISTS (
        SELECT 1 FROM public.accounting_periods
        WHERE organization_id = NEW.organization_id
          AND period_start = date_trunc('month', NEW.entry_date)::date AND status = 'CLOSED'
      ) THEN
        RAISE EXCEPTION 'Accounting period % is closed; reopen it before posting journal entries', to_char(NEW.entry_date, 'YYYY-MM');
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_journals_open_period_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_journals
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_accounting_period();

CREATE TRIGGER accounting_journal_lines_open_period_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_journal_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_accounting_period();

REVOKE EXECUTE ON FUNCTION public.enforce_open_accounting_period() FROM PUBLIC, anon, authenticated;
