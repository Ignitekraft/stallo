CREATE UNIQUE INDEX accounting_journals_one_opening_balance_per_org
  ON public.accounting_journals(organization_id)
  WHERE source_type = 'OPENING_BALANCE';

CREATE OR REPLACE FUNCTION public.set_accounting_opening_balances(
  _opening_date date,
  _balances jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_item jsonb;
  v_account_id uuid;
  v_account_type text;
  v_system_key text;
  v_debit numeric;
  v_credit numeric;
  v_total_debits numeric := 0;
  v_total_credits numeric := 0;
  v_opening_equity_id uuid;
  v_journal_id uuid := gen_random_uuid();
  v_seen_accounts uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can set opening balances';
  END IF;
  IF _opening_date IS NULL OR _opening_date > current_date THEN
    RAISE EXCEPTION 'Opening balance date must not be in the future';
  END IF;
  IF jsonb_typeof(_balances) IS DISTINCT FROM 'array' OR jsonb_array_length(_balances) = 0 THEN
    RAISE EXCEPTION 'Enter at least one opening balance';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.accounting_journals
    WHERE organization_id = v_org AND source_type = 'OPENING_BALANCE'
  ) THEN
    RAISE EXCEPTION 'Opening balances have already been set for this organization';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.accounting_journals
    WHERE organization_id = v_org AND entry_date <= _opening_date
  ) THEN
    RAISE EXCEPTION 'Opening balance date must be before the earliest existing journal entry';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(_balances)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR NULLIF(v_item->>'account_id', '') IS NULL THEN
      RAISE EXCEPTION 'Each opening balance must include an account';
    END IF;
    v_account_id := (v_item->>'account_id')::uuid;
    v_debit := COALESCE(NULLIF(v_item->>'debit', '')::numeric, 0);
    v_credit := COALESCE(NULLIF(v_item->>'credit', '')::numeric, 0);
    IF v_debit < 0 OR v_credit < 0 OR v_debit <> round(v_debit, 2) OR v_credit <> round(v_credit, 2) THEN
      RAISE EXCEPTION 'Opening balances must be non-negative and limited to two decimal places';
    END IF;
    IF (v_debit > 0 AND v_credit > 0) OR (v_debit = 0 AND v_credit = 0) THEN
      RAISE EXCEPTION 'Each opening balance must have an amount on exactly one side';
    END IF;
    IF v_account_id = ANY(v_seen_accounts) THEN
      RAISE EXCEPTION 'An account can only appear once in opening balances';
    END IF;
    v_seen_accounts := array_append(v_seen_accounts, v_account_id);

    SELECT account_type, system_key INTO v_account_type, v_system_key
    FROM public.accounting_accounts
    WHERE id = v_account_id AND organization_id = v_org AND is_active;
    IF NOT FOUND OR v_account_type NOT IN ('ASSET', 'LIABILITY', 'EQUITY') OR v_system_key = 'opening_equity' THEN
      RAISE EXCEPTION 'Choose an active asset, liability, or equity account (not Opening balance equity)';
    END IF;
    v_total_debits := v_total_debits + v_debit;
    v_total_credits := v_total_credits + v_credit;
  END LOOP;

  SELECT id INTO v_opening_equity_id
  FROM public.accounting_accounts
  WHERE organization_id = v_org AND system_key = 'opening_equity' AND is_active;
  IF v_opening_equity_id IS NULL THEN
    RAISE EXCEPTION 'Opening balance equity account is unavailable';
  END IF;

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name, description, created_by
  ) VALUES (
    v_journal_id, v_org, _opening_date, 'OPENING_BALANCE', v_org,
    'Organization-wide', 'Opening balances at conversion date', v_uid
  );

  FOR v_item IN SELECT value FROM jsonb_array_elements(_balances)
  LOOP
    v_account_id := (v_item->>'account_id')::uuid;
    v_debit := COALESCE(NULLIF(v_item->>'debit', '')::numeric, 0);
    v_credit := COALESCE(NULLIF(v_item->>'credit', '')::numeric, 0);
    INSERT INTO public.accounting_journal_lines (
      organization_id, journal_id, account_id, description, debit, credit
    ) VALUES (
      v_org, v_journal_id, v_account_id, 'Opening balance', v_debit, v_credit
    );
  END LOOP;

  IF v_total_debits > v_total_credits THEN
    INSERT INTO public.accounting_journal_lines (
      organization_id, journal_id, account_id, description, credit
    ) VALUES (
      v_org, v_journal_id, v_opening_equity_id, 'Opening balance offset', v_total_debits - v_total_credits
    );
  ELSIF v_total_credits > v_total_debits THEN
    INSERT INTO public.accounting_journal_lines (
      organization_id, journal_id, account_id, description, debit
    ) VALUES (
      v_org, v_journal_id, v_opening_equity_id, 'Opening balance offset', v_total_credits - v_total_debits
    );
  END IF;
  RETURN v_journal_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_accounting_opening_balances(date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_accounting_opening_balances(date, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_accounting_opening_date()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_opening_date date;
BEGIN
  IF NEW.source_type = 'OPENING_BALANCE' THEN
    RETURN NEW;
  END IF;
  SELECT entry_date INTO v_opening_date
  FROM public.accounting_journals
  WHERE organization_id = NEW.organization_id AND source_type = 'OPENING_BALANCE';
  IF v_opening_date IS NOT NULL AND NEW.entry_date < v_opening_date THEN
    RAISE EXCEPTION 'Journal entries cannot be dated before the opening balance date (%)', v_opening_date;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_accounting_opening_date
  BEFORE INSERT OR UPDATE OF entry_date, organization_id, source_type
  ON public.accounting_journals
  FOR EACH ROW EXECUTE FUNCTION public.enforce_accounting_opening_date();

REVOKE EXECUTE ON FUNCTION public.enforce_accounting_opening_date() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_accounting_balances(_as_of date)
RETURNS TABLE(account_id uuid, debit numeric, credit numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can view accounting balances';
  END IF;
  IF _as_of IS NULL OR _as_of > current_date THEN
    RAISE EXCEPTION 'Balance sheet date must not be in the future';
  END IF;
  RETURN QUERY
  SELECT jl.account_id, sum(jl.debit), sum(jl.credit)
  FROM public.accounting_journals j
  JOIN public.accounting_journal_lines jl
    ON jl.organization_id = j.organization_id AND jl.journal_id = j.id
  WHERE j.organization_id = v_org
    AND j.status = 'POSTED'
    AND j.entry_date <= _as_of
  GROUP BY jl.account_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_accounting_balances(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_accounting_balances(date) TO authenticated;
