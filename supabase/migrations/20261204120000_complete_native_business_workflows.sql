CREATE OR REPLACE FUNCTION public.get_end_of_day_branches(_organization_id uuid)
RETURNS TABLE (branch_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR _organization_id IS NULL
     OR NOT (
       public.has_org_permission(auth.uid(), _organization_id, 'end_of_day', 'view')
       OR public.has_org_permission(auth.uid(), _organization_id, 'end_of_day', 'create')
       OR public.has_org_permission(auth.uid(), _organization_id, 'end_of_day', 'edit')
       OR public.has_org_permission(auth.uid(), _organization_id, 'end_of_day', 'approve')
       OR public.has_org_permission(auth.uid(), _organization_id, 'pos', 'view')
       OR public.has_org_permission(auth.uid(), _organization_id, 'pos', 'create')
       OR public.has_org_permission(auth.uid(), _organization_id, 'pos', 'edit')
     ) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT branch.name
    FROM public.branches AS branch
    WHERE branch.organization_id = _organization_id
      AND branch.is_active
    ORDER BY branch.name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_end_of_day_branches(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_end_of_day_branches(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_accounting_branches(_organization_id uuid)
RETURNS TABLE (branch_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR _organization_id IS NULL
     OR NOT (
       public.has_org_permission(auth.uid(), _organization_id, 'accounting', 'view')
       OR public.has_org_permission(auth.uid(), _organization_id, 'accounting', 'create')
     ) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT branch.name
    FROM public.branches AS branch
    WHERE branch.organization_id = _organization_id
    ORDER BY branch.name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_accounting_branches(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_accounting_branches(uuid) TO authenticated;

DROP POLICY IF EXISTS cash_sessions_permission_insert ON public.cash_sessions;
CREATE POLICY cash_sessions_permission_insert
  ON public.cash_sessions FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (
      public.has_org_permission(auth.uid(), organization_id, 'end_of_day', 'create')
      OR public.has_table_permission(auth.uid(), organization_id, 'cash_sessions', 'INSERT')
    )
  );

CREATE OR REPLACE FUNCTION public.open_cash_session(_branch_name text, _opening_balance numeric)
RETURNS public.cash_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_session public.cash_sessions;
  v_opening_balance numeric := COALESCE(_opening_balance, 0);
BEGIN
  IF v_uid IS NULL OR v_org IS NULL
     OR NOT (
       public.has_org_permission(v_uid, v_org, 'end_of_day', 'create')
       OR public.has_table_permission(v_uid, v_org, 'cash_sessions', 'INSERT')
     ) THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(BTRIM(_branch_name), '') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.branches
       WHERE organization_id = v_org
         AND name = BTRIM(_branch_name)
         AND is_active
     ) THEN
    RAISE EXCEPTION 'Choose an active branch in this organization' USING ERRCODE = '22023';
  END IF;
  IF v_opening_balance < 0 OR v_opening_balance <> ROUND(v_opening_balance, 2) THEN
    RAISE EXCEPTION 'Opening cash must be non-negative and limited to two decimal places' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_org::text), hashtext(v_uid::text || ':' || BTRIM(_branch_name)));
  IF EXISTS (
    SELECT 1 FROM public.cash_sessions
    WHERE organization_id = v_org
      AND user_id = v_uid
      AND branch_name = BTRIM(_branch_name)
      AND status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'You already have an open session for this branch';
  END IF;

  INSERT INTO public.cash_sessions (organization_id, user_id, branch_name, opening_balance)
  VALUES (v_org, v_uid, BTRIM(_branch_name), v_opening_balance)
  RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_cash_session(
  _session_id uuid,
  _counted_cash numeric,
  _notes text DEFAULT NULL
)
RETURNS public.cash_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.cash_sessions;
  v_cash_sales numeric;
  v_expected numeric;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF _counted_cash IS NULL OR _counted_cash < 0 OR _counted_cash <> ROUND(_counted_cash, 2) THEN
    RAISE EXCEPTION 'Counted cash must be non-negative and limited to two decimal places' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session
  FROM public.cash_sessions
  WHERE id = _session_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Session not found'; END IF;
  IF NOT public.has_table_permission(v_uid, v_session.organization_id, 'cash_sessions', 'UPDATE') THEN
    RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501';
  END IF;
  IF v_session.status = 'CLOSED' THEN RAISE EXCEPTION 'Session already closed'; END IF;

  SELECT COALESCE(SUM(total_amount), 0) INTO v_cash_sales
  FROM public.orders
  WHERE organization_id = v_session.organization_id
    AND cash_session_id = _session_id
    AND payment_method = 'CASH'
    AND status = 'PAID';

  v_expected := v_session.opening_balance + v_cash_sales;
  UPDATE public.cash_sessions
  SET closing_balance = _counted_cash,
      expected_cash = v_expected,
      variance = _counted_cash - v_expected,
      notes = NULLIF(BTRIM(_notes), ''),
      status = 'CLOSED',
      closed_at = now()
  WHERE id = _session_id
    AND organization_id = v_session.organization_id
  RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.open_cash_session(text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_cash_session(text, numeric) TO authenticated;
REVOKE ALL ON FUNCTION public.close_cash_session(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_cash_session(uuid, numeric, text) TO authenticated;
