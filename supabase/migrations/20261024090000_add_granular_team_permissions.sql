CREATE TABLE IF NOT EXISTS public.organization_access_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

REVOKE ALL ON TABLE public.organization_access_profiles FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_access_profiles TO authenticated, service_role;

ALTER TABLE public.organization_members
  ADD COLUMN IF NOT EXISTS access_profile_id uuid REFERENCES public.organization_access_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS permission_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.organization_invites
  ADD COLUMN IF NOT EXISTS access_profile_id uuid REFERENCES public.organization_access_profiles(id) ON DELETE SET NULL;

ALTER TABLE public.organization_members
  DROP CONSTRAINT IF EXISTS organization_members_permission_overrides_object;
ALTER TABLE public.organization_members
  ADD CONSTRAINT organization_members_permission_overrides_object
  CHECK (jsonb_typeof(permission_overrides) = 'object');

CREATE INDEX IF NOT EXISTS organization_members_access_profile_idx
  ON public.organization_members(access_profile_id);
CREATE INDEX IF NOT EXISTS organization_invites_access_profile_idx
  ON public.organization_invites(access_profile_id);

CREATE OR REPLACE FUNCTION public.has_org_permission(
  _user_id uuid,
  _organization_id uuid,
  _area text,
  _action text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_profile_id uuid;
  v_profile_permissions jsonb;
  v_overrides jsonb;
  v_value text;
BEGIN
  IF _user_id IS NULL OR _organization_id IS NULL OR _area IS NULL OR _action IS NULL
     OR _action NOT IN ('view', 'create', 'edit', 'delete', 'approve') THEN
    RETURN false;
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' AND _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  SELECT m.role::text, m.access_profile_id, m.permission_overrides
    INTO v_role, v_profile_id, v_overrides
    FROM public.organization_members AS m
   WHERE m.user_id = _user_id
     AND m.organization_id = _organization_id
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_role = 'owner' THEN
    RETURN true;
  END IF;

  v_value := v_overrides #>> ARRAY[_area, _action];
  IF v_value IS NOT NULL THEN
    RETURN v_value = 'true';
  END IF;

  IF v_profile_id IS NOT NULL THEN
    SELECT p.permissions INTO v_profile_permissions
      FROM public.organization_access_profiles AS p
     WHERE p.id = v_profile_id
       AND p.organization_id = _organization_id;
    v_value := v_profile_permissions #>> ARRAY[_area, _action];
    RETURN COALESCE(v_value = 'true', false);
  END IF;

  IF v_role = 'manager' THEN
    RETURN true;
  END IF;

  IF v_role = 'cashier' THEN
    RETURN CASE
      WHEN _area = 'dashboard' AND _action = 'view' THEN true
      WHEN _area = 'pos' AND _action IN ('view', 'create', 'edit', 'approve') THEN true
      WHEN _area = 'products' AND _action = 'view' THEN true
      WHEN _area = 'customers' AND _action IN ('view', 'create', 'edit') THEN true
      WHEN _area IN ('bookings', 'jobs') AND _action IN ('view', 'create', 'edit') THEN true
      WHEN _area = 'service_invoices' AND _action IN ('view', 'create', 'edit', 'approve') THEN true
      WHEN _area = 'people_hr' AND _action = 'view' THEN true
      ELSE false
    END;
  END IF;

  RETURN v_role = 'staff' AND _area = 'people_hr' AND _action = 'view';
END;
$$;

REVOKE ALL ON FUNCTION public.has_org_permission(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_org_permission(uuid, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_table_permission(
  _user_id uuid,
  _organization_id uuid,
  _table_name text,
  _operation text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_action text := CASE _operation
    WHEN 'SELECT' THEN 'view'
    WHEN 'INSERT' THEN 'create'
    WHEN 'UPDATE' THEN 'edit'
    WHEN 'DELETE' THEN 'delete'
    ELSE NULL
  END;
  v_area text;
BEGIN
  IF v_action IS NULL THEN
    RETURN false;
  END IF;

  CASE _table_name
    WHEN 'branches' THEN v_area := 'settings';
    WHEN 'organization_settings' THEN
      IF _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'settings', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'view');
      END IF;
      v_area := 'settings';
    WHEN 'product_merge_history' THEN
      RETURN public.has_org_permission(_user_id, _organization_id, 'products', 'delete');
    WHEN 'products' THEN
      IF _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'products', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'stock_take', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'profitability', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'dead_stock', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'price_history', 'view');
      END IF;
      v_area := 'products';
    WHEN 'price_history' THEN v_area := 'price_history';
    WHEN 'inventory' THEN
      RETURN public.has_org_permission(_user_id, _organization_id, 'products', v_action)
        OR public.has_org_permission(_user_id, _organization_id, 'stock_take', v_action)
        OR (_operation = 'SELECT' AND (
          public.has_org_permission(_user_id, _organization_id, 'pos', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'profitability', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'dead_stock', 'view')
        ));
    WHEN 'stock_movements' THEN
      RETURN public.has_org_permission(_user_id, _organization_id, 'stock_take', v_action)
        OR public.has_org_permission(_user_id, _organization_id, 'products', v_action)
        OR (_operation = 'SELECT' AND (
          public.has_org_permission(_user_id, _organization_id, 'pos', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'profitability', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'dead_stock', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'price_history', 'view')
        ))
        OR (_operation = 'INSERT' AND public.has_org_permission(_user_id, _organization_id, 'pos', 'create'));
    WHEN 'customers' THEN
      IF _operation = 'UPDATE' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'customers', 'edit')
          OR public.has_org_permission(_user_id, _organization_id, 'receivables', 'approve')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'approve');
      END IF;
      RETURN public.has_org_permission(_user_id, _organization_id, 'customers', v_action)
        OR (_operation = 'SELECT' AND (
          public.has_org_permission(_user_id, _organization_id, 'pos', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'receivables', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'create')
        ))
        OR (_operation = 'INSERT' AND (
          public.has_org_permission(_user_id, _organization_id, 'pos', 'create')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'create')
        ))
        OR (_operation = 'UPDATE' AND public.has_org_permission(_user_id, _organization_id, 'pos', 'approve'));
    WHEN 'customer_ledger' THEN
      RETURN public.has_org_permission(_user_id, _organization_id, 'customers', v_action)
        OR public.has_org_permission(_user_id, _organization_id, 'receivables', v_action)
        OR (_operation IN ('SELECT', 'INSERT') AND public.has_org_permission(_user_id, _organization_id, 'pos', CASE WHEN _operation = 'SELECT' THEN 'view' ELSE 'create' END));
    WHEN 'customer_debts' THEN
      IF _operation = 'UPDATE' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'receivables', 'edit')
          OR public.has_org_permission(_user_id, _organization_id, 'receivables', 'approve');
      END IF;
      RETURN public.has_org_permission(_user_id, _organization_id, 'receivables', v_action)
        OR (_operation = 'INSERT' AND public.has_org_permission(_user_id, _organization_id, 'pos', 'create'));
    WHEN 'debt_payments' THEN
      IF _operation = 'INSERT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'receivables', 'create')
          OR public.has_org_permission(_user_id, _organization_id, 'receivables', 'approve');
      END IF;
      v_area := 'receivables';
    WHEN 'financial_accounts', 'payment_intents', 'payment_transactions',
         'provider_events', 'platform_fee_transactions', 'settlement_records',
         'settlement_record_items', 'financial_ledger_transactions',
         'financial_ledger_entries', 'financial_reconciliation_runs',
         'financial_reconciliation_exceptions', 'financial_accounting_mappings',
         'financial_reconciliation_adjustments', 'unmatched_provider_transactions' THEN
      IF _operation <> 'SELECT' THEN RETURN false; END IF;
      RETURN public.has_org_permission(_user_id, _organization_id, 'financials', 'view')
        OR (_table_name IN ('payment_intents', 'payment_transactions')
          AND public.has_org_permission(_user_id, _organization_id, 'pos', 'view'));
    WHEN 'payment_terminals' THEN
      IF _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'financials', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'settings', 'view');
      END IF;
      RETURN public.has_org_permission(_user_id, _organization_id, 'financials', v_action)
        OR public.has_org_permission(_user_id, _organization_id, 'settings', v_action);
    WHEN 'platform_fee_rules' THEN
      IF _operation = 'SELECT' AND _organization_id IS NULL THEN RETURN true; END IF;
      v_action := CASE _operation
        WHEN 'SELECT' THEN 'view'
        WHEN 'INSERT' THEN 'create'
        WHEN 'UPDATE' THEN 'edit'
        WHEN 'DELETE' THEN 'delete'
        ELSE NULL
      END;
      RETURN public.has_org_permission(_user_id, _organization_id, 'financials', v_action);
    WHEN 'orders', 'order_items', 'cash_sessions' THEN
      IF _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'orders', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'end_of_day', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'accounting', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'financials', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'profitability', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'view');
      END IF;
      IF _table_name = 'orders' AND _operation = 'UPDATE' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'orders', 'edit')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'edit')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'approve');
      END IF;
      IF _table_name = 'cash_sessions' AND _operation = 'UPDATE' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'end_of_day', 'edit')
          OR public.has_org_permission(_user_id, _organization_id, 'end_of_day', 'approve')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'edit');
      END IF;
      IF _table_name IN ('orders', 'order_items') AND _operation = 'INSERT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'orders', 'create')
          OR public.has_org_permission(_user_id, _organization_id, 'pos', 'create')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'create');
      END IF;
      RETURN public.has_org_permission(_user_id, _organization_id, 'orders', v_action)
        OR public.has_org_permission(_user_id, _organization_id, 'pos', CASE
          WHEN _operation = 'SELECT' THEN 'view'
          WHEN _operation = 'INSERT' THEN 'create'
          WHEN _operation = 'UPDATE' THEN 'edit'
          ELSE v_action END);
    WHEN 'sync_logs', 'website_integrations' THEN v_area := 'website_sync';
    WHEN 'accounting_accounts', 'accounting_journals', 'accounting_journal_lines',
         'accounting_expenses', 'accounting_expense_payments', 'accounting_periods',
         'accounting_period_events' THEN v_area := 'accounting';
    WHEN 'hr_employees', 'hr_compensation', 'hr_attendance', 'hr_leave_requests',
         'hr_payroll_settings', 'hr_payroll_runs', 'hr_payroll_items' THEN
      IF _table_name IN ('hr_compensation', 'hr_payroll_settings', 'hr_payroll_runs')
         AND _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'people_hr', 'edit');
      END IF;
      v_area := 'people_hr';
    WHEN 'service_categories', 'services' THEN
      IF _operation = 'SELECT' THEN
        RETURN public.has_org_permission(_user_id, _organization_id, 'services', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'bookings', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'bookings', 'create')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'view')
          OR public.has_org_permission(_user_id, _organization_id, 'service_invoices', 'create');
      END IF;
      v_area := 'services';
    WHEN 'bookings' THEN v_area := 'bookings';
    WHEN 'jobs' THEN v_area := 'jobs';
    WHEN 'service_invoices', 'service_invoice_items' THEN v_area := 'service_invoices';
    WHEN 'provider_subaccounts', 'api_keys' THEN v_area := 'settings';
    WHEN 'pricing_plans', 'organization_subscriptions', 'platform_subscription_requests' THEN v_area := 'pricing';
    WHEN 'organization_deletion_requests' THEN v_area := 'settings';
    WHEN 'audit_logs', 'audit_trail' THEN v_area := 'audit_trail';
    ELSE RETURN false;
  END CASE;

  RETURN public.has_org_permission(_user_id, _organization_id, v_area, v_action);
END;
$$;

REVOKE ALL ON FUNCTION public.has_table_permission(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_table_permission(uuid, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_website_sync_job_permission(
  _user_id uuid,
  _integration_id uuid,
  _operation text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organization_id uuid;
  v_action text := CASE _operation
    WHEN 'SELECT' THEN 'view'
    WHEN 'INSERT' THEN 'create'
    WHEN 'UPDATE' THEN 'edit'
    WHEN 'DELETE' THEN 'delete'
    ELSE NULL
  END;
BEGIN
  IF _user_id IS NULL OR _integration_id IS NULL OR v_action IS NULL THEN
    RETURN false;
  END IF;
  IF public.is_platform_admin(_user_id) THEN
    RETURN true;
  END IF;

  SELECT organization_id INTO v_organization_id
    FROM public.website_integrations
   WHERE id = _integration_id;
  RETURN FOUND
    AND public.has_org_permission(_user_id, v_organization_id, 'website_sync', v_action);
END;
$$;

REVOKE ALL ON FUNCTION public.has_website_sync_job_permission(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_website_sync_job_permission(uuid, uuid, text) TO authenticated, service_role;

DO $$
DECLARE
  v_table text;
  v_policy record;
  v_tables text[] := ARRAY[
    'branches', 'products', 'inventory', 'stock_movements', 'customers',
    'customer_ledger', 'customer_debts', 'debt_payments', 'orders', 'order_items',
    'cash_sessions', 'price_history', 'product_merge_history', 'sync_logs',
    'website_integrations', 'api_keys', 'organization_settings',
    'accounting_accounts', 'accounting_journals',
    'accounting_journal_lines', 'accounting_expenses', 'accounting_expense_payments',
    'accounting_periods', 'accounting_period_events', 'hr_employees',
    'hr_compensation', 'hr_attendance', 'hr_leave_requests', 'hr_payroll_settings',
    'hr_payroll_runs', 'hr_payroll_items', 'service_categories', 'services',
    'bookings', 'jobs', 'service_invoices', 'service_invoice_items',
    'financial_accounts', 'payment_terminals', 'payment_intents', 'payment_transactions',
    'provider_events', 'platform_fee_transactions', 'settlement_records',
    'settlement_record_items', 'platform_fee_rules',
    'financial_ledger_transactions', 'financial_ledger_entries',
    'financial_reconciliation_runs', 'financial_reconciliation_exceptions',
    'financial_accounting_mappings', 'financial_reconciliation_adjustments',
    'unmatched_provider_transactions', 'provider_subaccounts',
    'pricing_plans', 'organization_subscriptions', 'platform_subscription_requests',
    'organization_deletion_requests', 'audit_logs', 'audit_trail'
  ];
  v_has_org_column boolean;
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NULL THEN
      CONTINUE;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'organization_id'
    ) INTO v_has_org_column;
    IF NOT v_has_org_column AND v_table <> 'service_invoice_items' THEN
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    FOR v_policy IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', v_policy.policyname, v_table);
    END LOOP;

    IF v_table = 'service_invoice_items' THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.service_invoices si WHERE si.id = invoice_id AND public.has_table_permission(auth.uid(), si.organization_id, %L, ''SELECT'')))',
        v_table || '_permission_select', v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.service_invoices si WHERE si.id = invoice_id AND public.has_table_permission(auth.uid(), si.organization_id, %L, ''INSERT'')))',
        v_table || '_permission_insert', v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.service_invoices si WHERE si.id = invoice_id AND public.has_table_permission(auth.uid(), si.organization_id, %L, ''UPDATE''))) WITH CHECK (EXISTS (SELECT 1 FROM public.service_invoices si WHERE si.id = invoice_id AND public.has_table_permission(auth.uid(), si.organization_id, %L, ''UPDATE'')))',
        v_table || '_permission_update', v_table, v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.service_invoices si WHERE si.id = invoice_id AND public.has_table_permission(auth.uid(), si.organization_id, %L, ''DELETE'')))',
        v_table || '_permission_delete', v_table, v_table
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.has_table_permission(auth.uid(), organization_id, %L, ''SELECT''))',
        v_table || '_permission_select', v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_table_permission(auth.uid(), organization_id, %L, ''INSERT''))',
        v_table || '_permission_insert', v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.has_table_permission(auth.uid(), organization_id, %L, ''UPDATE'')) WITH CHECK (public.has_table_permission(auth.uid(), organization_id, %L, ''UPDATE''))',
        v_table || '_permission_update', v_table, v_table, v_table
      );
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.has_table_permission(auth.uid(), organization_id, %L, ''DELETE''))',
        v_table || '_permission_delete', v_table, v_table
      );
    END IF;

  END LOOP;
END $$;

ALTER TABLE public.website_sync_jobs ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  v_policy record;
BEGIN
  FOR v_policy IN
    SELECT policyname FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'website_sync_jobs'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.website_sync_jobs', v_policy.policyname);
  END LOOP;
END $$;
CREATE POLICY website_sync_jobs_permission_select ON public.website_sync_jobs
  FOR SELECT TO authenticated
  USING (public.has_website_sync_job_permission(auth.uid(), integration_id, 'SELECT'));
CREATE POLICY website_sync_jobs_permission_insert ON public.website_sync_jobs
  FOR INSERT TO authenticated
  WITH CHECK (public.has_website_sync_job_permission(auth.uid(), integration_id, 'INSERT'));
CREATE POLICY website_sync_jobs_permission_update ON public.website_sync_jobs
  FOR UPDATE TO authenticated
  USING (public.has_website_sync_job_permission(auth.uid(), integration_id, 'UPDATE'))
  WITH CHECK (public.has_website_sync_job_permission(auth.uid(), integration_id, 'UPDATE'));
CREATE POLICY website_sync_jobs_permission_delete ON public.website_sync_jobs
  FOR DELETE TO authenticated
  USING (public.has_website_sync_job_permission(auth.uid(), integration_id, 'DELETE'));

DROP POLICY IF EXISTS platform_subscription_requests_permission_select ON public.platform_subscription_requests;
CREATE POLICY platform_subscription_requests_permission_select
  ON public.platform_subscription_requests FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.has_table_permission(auth.uid(), organization_id, 'platform_subscription_requests', 'SELECT')
  );
DROP POLICY IF EXISTS platform_subscription_requests_permission_insert ON public.platform_subscription_requests;
CREATE POLICY platform_subscription_requests_permission_insert
  ON public.platform_subscription_requests FOR INSERT TO authenticated
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR public.has_table_permission(auth.uid(), organization_id, 'platform_subscription_requests', 'INSERT')
  );
DROP POLICY IF EXISTS platform_subscription_requests_permission_update ON public.platform_subscription_requests;
CREATE POLICY platform_subscription_requests_permission_update
  ON public.platform_subscription_requests FOR UPDATE TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.has_table_permission(auth.uid(), organization_id, 'platform_subscription_requests', 'UPDATE')
  )
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR public.has_table_permission(auth.uid(), organization_id, 'platform_subscription_requests', 'UPDATE')
  );
DROP POLICY IF EXISTS platform_subscription_requests_permission_delete ON public.platform_subscription_requests;
CREATE POLICY platform_subscription_requests_permission_delete
  ON public.platform_subscription_requests FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS organization_deletion_requests_permission_select ON public.organization_deletion_requests;
CREATE POLICY organization_deletion_requests_permission_select
  ON public.organization_deletion_requests FOR SELECT TO authenticated
  USING (
    requested_by = auth.uid()
    OR
    public.is_platform_admin(auth.uid())
    OR public.has_table_permission(auth.uid(), organization_id, 'organization_deletion_requests', 'SELECT')
  );
DROP POLICY IF EXISTS organization_deletion_requests_permission_insert ON public.organization_deletion_requests;
CREATE POLICY organization_deletion_requests_permission_insert
  ON public.organization_deletion_requests FOR INSERT TO authenticated
  WITH CHECK (
    requested_by = auth.uid()
    AND public.has_table_permission(auth.uid(), organization_id, 'organization_deletion_requests', 'INSERT')
  );
DROP POLICY IF EXISTS organization_deletion_requests_permission_update ON public.organization_deletion_requests;
CREATE POLICY organization_deletion_requests_permission_update
  ON public.organization_deletion_requests FOR UPDATE TO authenticated
  USING (public.is_platform_admin(auth.uid()))
  WITH CHECK (public.is_platform_admin(auth.uid()));
DROP POLICY IF EXISTS organization_deletion_requests_permission_delete ON public.organization_deletion_requests;
CREATE POLICY organization_deletion_requests_permission_delete
  ON public.organization_deletion_requests FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS hr_employees_permission_select ON public.hr_employees;
CREATE POLICY hr_employees_permission_select ON public.hr_employees
  FOR SELECT TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR EXISTS (
      SELECT 1 FROM public.organization_members AS member
       WHERE member.id = organization_member_id
         AND member.organization_id = hr_employees.organization_id
         AND member.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS hr_compensation_permission_select ON public.hr_compensation;
CREATE POLICY hr_compensation_permission_select ON public.hr_compensation
  FOR SELECT TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit'));

DROP POLICY IF EXISTS hr_attendance_permission_select ON public.hr_attendance;
CREATE POLICY hr_attendance_permission_select ON public.hr_attendance
  FOR SELECT TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_attendance.employee_id
         AND employee.organization_id = hr_attendance.organization_id
         AND member.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS hr_attendance_permission_insert ON public.hr_attendance;
CREATE POLICY hr_attendance_self_insert ON public.hr_attendance
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'create')
    OR public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR (
      attendance_date = current_date
      AND clock_in IS NOT NULL
      AND status = 'PRESENT'
      AND recorded_by = auth.uid()
      AND EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_attendance.employee_id
         AND employee.organization_id = hr_attendance.organization_id
         AND member.user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS hr_attendance_permission_update ON public.hr_attendance;
CREATE POLICY hr_attendance_self_update ON public.hr_attendance
  FOR UPDATE TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_attendance.employee_id
         AND employee.organization_id = hr_attendance.organization_id
         AND member.user_id = auth.uid()
    )
  )
  WITH CHECK (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR (
      attendance_date = current_date
      AND clock_in IS NOT NULL
      AND status = 'PRESENT'
      AND recorded_by = auth.uid()
      AND EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_attendance.employee_id
         AND employee.organization_id = hr_attendance.organization_id
         AND member.user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS hr_leave_requests_permission_select ON public.hr_leave_requests;
CREATE POLICY hr_leave_requests_permission_select ON public.hr_leave_requests
  FOR SELECT TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_leave_requests.employee_id
         AND employee.organization_id = hr_leave_requests.organization_id
         AND member.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS hr_leave_requests_permission_insert ON public.hr_leave_requests;
CREATE POLICY hr_leave_requests_permission_insert ON public.hr_leave_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    (
      public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'create')
      AND status = 'PENDING'
      AND reviewed_by IS NULL
      AND reviewed_at IS NULL
    )
    OR public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'approve')
    OR EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_leave_requests.employee_id
         AND employee.organization_id = hr_leave_requests.organization_id
         AND member.user_id = auth.uid()
         AND hr_leave_requests.status = 'PENDING'
         AND hr_leave_requests.reviewed_by IS NULL
         AND hr_leave_requests.reviewed_at IS NULL
    )
  );

DROP POLICY IF EXISTS hr_payroll_items_permission_select ON public.hr_payroll_items;
CREATE POLICY hr_payroll_items_permission_select ON public.hr_payroll_items
  FOR SELECT TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'people_hr', 'edit')
    OR EXISTS (
      SELECT 1 FROM public.hr_employees AS employee
      JOIN public.organization_members AS member
        ON member.id = employee.organization_member_id
       AND member.organization_id = employee.organization_id
       WHERE employee.id = hr_payroll_items.employee_id
         AND employee.organization_id = hr_payroll_items.organization_id
         AND member.user_id = auth.uid()
    )
  );

ALTER TABLE public.organization_access_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  v_table text;
  v_policy record;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['organization_access_profiles', 'organization_members', 'organization_invites'] LOOP
    FOR v_policy IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = v_table
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', v_policy.policyname, v_table);
    END LOOP;
  END LOOP;
END $$;

CREATE POLICY access_profiles_read
  ON public.organization_access_profiles FOR SELECT TO authenticated
  USING (
    public.has_org_permission(auth.uid(), organization_id, 'team_access', 'view')
    OR EXISTS (
      SELECT 1 FROM public.organization_members AS m
       WHERE m.organization_id = organization_access_profiles.organization_id
         AND m.access_profile_id = organization_access_profiles.id
         AND m.user_id = auth.uid()
    )
  );
CREATE POLICY access_profiles_create
  ON public.organization_access_profiles FOR INSERT TO authenticated
  WITH CHECK (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'create'));
CREATE POLICY access_profiles_update
  ON public.organization_access_profiles FOR UPDATE TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit'))
  WITH CHECK (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit'));
CREATE POLICY access_profiles_delete
  ON public.organization_access_profiles FOR DELETE TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'delete'));

CREATE POLICY members_read
  ON public.organization_members FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_org_permission(auth.uid(), organization_id, 'team_access', 'view')
  );
CREATE POLICY members_update
  ON public.organization_members FOR UPDATE TO authenticated
  USING (
    user_id = auth.uid()
    OR public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit')
  )
  WITH CHECK (
    user_id = auth.uid()
    OR public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit')
  );
CREATE POLICY members_delete
  ON public.organization_members FOR DELETE TO authenticated
  USING (
    role <> 'owner'::public.app_role
    AND user_id <> auth.uid()
    AND public.has_org_permission(auth.uid(), organization_id, 'team_access', 'delete')
  );

CREATE POLICY invites_read
  ON public.organization_invites FOR SELECT TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'view'));
CREATE POLICY invites_create
  ON public.organization_invites FOR INSERT TO authenticated
  WITH CHECK (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'create'));
CREATE POLICY invites_update
  ON public.organization_invites FOR UPDATE TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit'))
  WITH CHECK (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'edit'));
CREATE POLICY invites_delete
  ON public.organization_invites FOR DELETE TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'team_access', 'delete'));

DO $$
DECLARE
  v_policy record;
BEGIN
  FOR v_policy IN
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'organizations'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.organizations', v_policy.policyname);
  END LOOP;
END $$;

CREATE POLICY organizations_member_read
  ON public.organizations FOR SELECT TO authenticated
  USING (public.has_org_role(
    auth.uid(), id, ARRAY['owner','manager','cashier','staff']::public.app_role[]
  ));
CREATE POLICY organizations_settings_update
  ON public.organizations FOR UPDATE TO authenticated
  USING (public.has_org_permission(auth.uid(), id, 'settings', 'edit'))
  WITH CHECK (public.has_org_permission(auth.uid(), id, 'settings', 'edit'));

DROP POLICY IF EXISTS cash_sessions_permission_insert ON public.cash_sessions;
CREATE POLICY cash_sessions_permission_insert
  ON public.cash_sessions FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.has_table_permission(auth.uid(), organization_id, 'cash_sessions', 'INSERT')
  );

GRANT INSERT ON public.product_merge_history TO authenticated;

CREATE OR REPLACE VIEW public.organization_settings_sensitive
WITH (security_invoker = on)
AS
SELECT
  id,
  organization_id,
  vat_number,
  sender_email,
  sender_name,
  reply_to_email,
  sender_domain_verified,
  resend_api_key,
  resend_api_key_verified
FROM public.organization_settings
WHERE public.has_org_permission(auth.uid(), organization_id, 'settings', 'edit');

GRANT SELECT ON public.organization_settings_sensitive TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_team_access_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_profile_org uuid;
  v_owner_count integer;
  v_org_id uuid;
BEGIN
  IF auth.role() = 'service_role' OR auth.uid() IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'organization_members' THEN
    v_org_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
    SELECT role::text INTO v_actor_role
      FROM public.organization_members
     WHERE organization_id = v_org_id
       AND user_id = auth.uid();

    IF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
        OR NEW.user_id IS DISTINCT FROM OLD.user_id
        OR NEW.invited_email IS DISTINCT FROM OLD.invited_email
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
      THEN
        RAISE EXCEPTION 'Membership identity fields cannot be changed' USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'owner'::public.app_role AND v_actor_role <> 'owner' THEN
        RAISE EXCEPTION 'Only an owner can change an owner membership' USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'owner'::public.app_role AND NEW.role <> 'owner'::public.app_role THEN
        SELECT count(*) INTO v_owner_count
          FROM public.organization_members
         WHERE organization_id = OLD.organization_id AND role = 'owner'::public.app_role;
        IF v_owner_count <= 1 THEN
          RAISE EXCEPTION 'An organization must keep at least one owner' USING ERRCODE = '23514';
        END IF;
      END IF;
      IF NEW.role = 'owner'::public.app_role AND v_actor_role <> 'owner' THEN
        RAISE EXCEPTION 'Only an owner can grant owner access' USING ERRCODE = '42501';
      END IF;
      IF OLD.user_id = auth.uid() AND v_actor_role <> 'owner' AND (
        NEW.role IS DISTINCT FROM OLD.role
        OR         NEW.access_profile_id IS DISTINCT FROM OLD.access_profile_id
        OR NEW.permission_overrides IS DISTINCT FROM OLD.permission_overrides
      ) THEN
        RAISE EXCEPTION 'Members may only update their own display name' USING ERRCODE = '42501';
      END IF;
      IF NEW.access_profile_id IS NOT NULL THEN
        SELECT organization_id INTO v_profile_org
          FROM public.organization_access_profiles WHERE id = NEW.access_profile_id;
        IF v_profile_org IS DISTINCT FROM NEW.organization_id THEN
          RAISE EXCEPTION 'Access profiles must belong to the same organization' USING ERRCODE = '42501';
        END IF;
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF OLD.role = 'owner'::public.app_role AND v_actor_role <> 'owner' THEN
        RAISE EXCEPTION 'Only an owner can remove an owner membership' USING ERRCODE = '42501';
      END IF;
      IF OLD.role = 'owner'::public.app_role THEN
        SELECT count(*) INTO v_owner_count
          FROM public.organization_members
         WHERE organization_id = OLD.organization_id AND role = 'owner'::public.app_role;
        IF v_owner_count <= 1 THEN
          RAISE EXCEPTION 'An organization must keep at least one owner' USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'organization_invites' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
        OR NEW.email IS DISTINCT FROM OLD.email
        OR NEW.token IS DISTINCT FROM OLD.token
        OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
        OR NEW.accepted_by IS DISTINCT FROM OLD.accepted_by
        OR NEW.created_at IS DISTINCT FROM OLD.created_at
      THEN
        RAISE EXCEPTION 'Invite identity and acceptance fields cannot be changed' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.access_profile_id IS NOT NULL THEN
      SELECT organization_id INTO v_profile_org
        FROM public.organization_access_profiles WHERE id = NEW.access_profile_id;
      IF v_profile_org IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'Access profiles must belong to the same organization' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.role = 'owner'::public.app_role
       AND NOT public.has_org_role(auth.uid(), NEW.organization_id, ARRAY['owner']::public.app_role[]) THEN
      RAISE EXCEPTION 'Only an owner can invite another owner' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_team_access_changes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_team_membership_changes ON public.organization_members;
CREATE TRIGGER guard_team_membership_changes
  BEFORE UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_team_access_changes();

DROP TRIGGER IF EXISTS guard_team_invite_profile ON public.organization_invites;
CREATE TRIGGER guard_team_invite_profile
  BEFORE INSERT OR UPDATE ON public.organization_invites
  FOR EACH ROW EXECUTE FUNCTION public.guard_team_access_changes();

CREATE OR REPLACE FUNCTION public.accept_organization_invite(_token text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv record;
  v_user_email text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_inv
    FROM public.organization_invites
   WHERE token = _token
   LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invite not found'; END IF;
  IF v_inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'Invite already used'; END IF;
  IF v_inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Invite revoked'; END IF;
  IF v_inv.expires_at < now() THEN RAISE EXCEPTION 'Invite expired'; END IF;

  SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
  IF lower(v_user_email) <> lower(v_inv.email) THEN
    RAISE EXCEPTION 'Invite was sent to a different email address';
  END IF;

  INSERT INTO public.organization_members (
    organization_id, user_id, role, invited_email, access_profile_id
  )
  VALUES (
    v_inv.organization_id, auth.uid(), v_inv.role, v_inv.email, v_inv.access_profile_id
  )
  ON CONFLICT (organization_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        access_profile_id = EXCLUDED.access_profile_id,
        permission_overrides = '{}'::jsonb;

  UPDATE public.organization_invites
     SET accepted_at = now(), accepted_by = auth.uid()
   WHERE id = v_inv.id;

  RETURN v_inv.organization_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.accept_organization_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_organization_invite(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.handle_new_user_org()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_name text;
  v_invite record;
BEGIN
  SELECT * INTO v_invite
    FROM public.organization_invites
   WHERE lower(email) = lower(new.email)
     AND accepted_at IS NULL
     AND revoked_at IS NULL
     AND expires_at > now()
   ORDER BY created_at DESC
   LIMIT 1;

  IF FOUND THEN
    INSERT INTO public.organization_members (
      organization_id, user_id, role, invited_email, access_profile_id
    )
    VALUES (
      v_invite.organization_id, new.id, v_invite.role, new.email, v_invite.access_profile_id
    )
    ON CONFLICT (organization_id, user_id) DO UPDATE
      SET role = EXCLUDED.role,
          access_profile_id = EXCLUDED.access_profile_id,
          permission_overrides = '{}'::jsonb;

    UPDATE public.organization_invites
       SET accepted_at = now(), accepted_by = new.id
     WHERE id = v_invite.id;
    RETURN new;
  END IF;

  v_name := coalesce(new.raw_user_meta_data->>'business_name', split_part(new.email,'@',1), 'My Business');
  INSERT INTO public.organizations (name) VALUES (v_name) RETURNING id INTO v_org_id;
  INSERT INTO public.organization_members (organization_id, user_id, role, invited_email)
    VALUES (v_org_id, new.id, 'owner', new.email);
  INSERT INTO public.organization_settings (organization_id, business_name, email)
    VALUES (v_org_id, v_name, new.email);
  RETURN new;
END;
$$;

ALTER FUNCTION public.record_debt_payment(uuid, numeric, text, text) SECURITY INVOKER;
ALTER FUNCTION public.sync_offline_cash_sale(
  uuid, uuid, text, timestamptz, uuid, numeric, numeric, numeric, numeric, jsonb
) SECURITY INVOKER;
ALTER FUNCTION public.sync_offline_service_booking(
  uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, numeric, integer
) SECURITY INVOKER;
ALTER FUNCTION public.post_accounting_expense(date, text, text, text, numeric, uuid, uuid) SECURITY INVOKER;
ALTER FUNCTION public.post_accounting_expense_payment(uuid, date, uuid, numeric) SECURITY INVOKER;
ALTER FUNCTION public.void_unpaid_accounting_expense(uuid) SECURITY INVOKER;
ALTER FUNCTION public.manage_accounting_period(date, text, text) SECURITY INVOKER;
ALTER FUNCTION public.set_accounting_opening_balances(date, jsonb) SECURITY INVOKER;
ALTER FUNCTION public.get_accounting_balances(date) SECURITY INVOKER;
ALTER FUNCTION public.create_hr_employee(text, text, text, text, text, text, text, text, text, date, uuid, numeric) SECURITY INVOKER;
ALTER FUNCTION public.record_hr_clock(uuid, text) SECURITY INVOKER;
ALTER FUNCTION public.merge_duplicate_products(uuid) SECURITY INVOKER;

DO $$
DECLARE
  v_function regprocedure;
  v_area text;
  v_action text;
  v_definition text;
  v_updated text;
BEGIN
  FOR v_function, v_area, v_action IN
    SELECT function_name::regprocedure, area, action
    FROM (VALUES
      ('public.post_accounting_expense(date,text,text,text,numeric,uuid,uuid)', 'accounting', 'create'),
      ('public.post_accounting_expense_payment(uuid,date,uuid,numeric)', 'accounting', 'approve'),
      ('public.void_unpaid_accounting_expense(uuid)', 'accounting', 'delete'),
      ('public.manage_accounting_period(date,text,text)', 'accounting', 'approve'),
      ('public.set_accounting_opening_balances(date,jsonb)', 'accounting', 'approve'),
      ('public.get_accounting_balances(date)', 'accounting', 'view'),
      ('public.create_hr_employee(text,text,text,text,text,text,text,text,text,date,uuid,numeric)', 'people_hr', 'create'),
      ('public.record_hr_clock(uuid,text)', 'people_hr', 'edit'),
      ('public.merge_duplicate_products(uuid)', 'products', 'delete')
    ) AS checks(function_name, area, action)
  LOOP
    v_definition := pg_get_functiondef(v_function);
    v_updated := regexp_replace(
      v_definition,
      $manager$NOT public\.has_org_role\(\s*v_uid,\s*v_org,\s*ARRAY\['owner'::public\.app_role,\s*'manager'::public\.app_role\]\s*\)$manager$,
      format('NOT public.has_org_permission(v_uid, v_org, %L, %L)', v_area, v_action),
      'g'
    );
    IF v_function = 'public.merge_duplicate_products(uuid)'::regprocedure THEN
      v_updated := regexp_replace(
        v_updated,
        $merge$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*_organization_id,\s*ARRAY\['owner'::public\.app_role,\s*'manager'::public\.app_role\]\s*\)$merge$,
        format('NOT public.has_org_permission(auth.uid(), _organization_id, %L, %L)', v_area, v_action),
        'g'
      );
    END IF;
    IF v_updated = v_definition THEN
      RAISE EXCEPTION 'Could not update the permission check in %', v_function;
    END IF;
    EXECUTE v_updated;
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', v_function);
  END LOOP;

  FOR v_function, v_area, v_action IN
    SELECT function_name::regprocedure, area, action
    FROM (VALUES
      ('public.checkout_order_internal(uuid,text)', 'pos', 'approve'),
      ('public.create_debt_for_order_internal(uuid,date,text)', 'pos', 'approve'),
      ('public.record_debt_payment(uuid,numeric,text,text)', 'receivables', 'approve')
    ) AS checks(function_name, area, action)
  LOOP
    v_definition := pg_get_functiondef(v_function);
    v_updated := regexp_replace(
      v_definition,
      $roles$NOT public\.has_org_role\(\s*v_uid,\s*v_order\.organization_id,\s*ARRAY\['owner',\s*'manager',\s*'cashier',\s*'staff'\]::public\.app_role\[\]\s*\)$roles$,
      format('NOT public.has_org_permission(v_uid, v_order.organization_id, %L, %L)', v_area, v_action),
      'g'
    );
    v_updated := regexp_replace(
      v_updated,
      $roles$NOT public\.has_org_role\(\s*v_uid,\s*v_debt\.organization_id,\s*ARRAY\['owner',\s*'manager',\s*'cashier',\s*'staff'\]::public\.app_role\[\]\s*\)$roles$,
      format('NOT public.has_org_permission(v_uid, v_debt.organization_id, %L, %L)', v_area, v_action),
      'g'
    );
    IF v_updated = v_definition THEN
      RAISE EXCEPTION 'Could not update the permission check in %', v_function;
    END IF;
    EXECUTE v_updated;
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', v_function);
  END LOOP;

  FOR v_function, v_area, v_action IN
    SELECT function_name::regprocedure, area, action
    FROM (VALUES
      ('public.sync_offline_cash_sale(uuid,uuid,text,timestamptz,uuid,numeric,numeric,numeric,numeric,jsonb)', 'pos', 'approve'),
      ('public.sync_offline_service_booking(uuid,uuid,uuid,uuid,uuid,text,text,timestamptz,timestamptz,text,numeric,integer)', 'bookings', 'create')
    ) AS checks(function_name, area, action)
  LOOP
    v_definition := pg_get_functiondef(v_function);
    v_updated := regexp_replace(
      v_definition,
      $roles$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*_organization_id,\s*ARRAY\['owner'(?:::public\.app_role)?,\s*'manager'(?:::public\.app_role)?,\s*'cashier'(?:::public\.app_role)?,\s*'staff'(?:::public\.app_role)?\](?:::public\.app_role\[\])?\s*\)$roles$,
      format('NOT public.has_org_permission(auth.uid(), _organization_id, %L, %L)', v_area,
        CASE WHEN v_function = 'public.sync_offline_cash_sale(uuid,uuid,text,timestamptz,uuid,numeric,numeric,numeric,numeric,jsonb)'::regprocedure THEN 'create' ELSE v_action END),
      'g'
    );
    v_updated := regexp_replace(
      v_updated,
      $roles$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*_organization_id,\s*ARRAY\['owner',\s*'manager'\]::public\.app_role\[\]\s*\)$roles$,
      format('NOT public.has_org_permission(auth.uid(), _organization_id, %L, %L)', v_area, v_action),
      'g'
    );
    IF v_updated = v_definition THEN
      RAISE EXCEPTION 'Could not update the permission check in %', v_function;
    END IF;
    EXECUTE v_updated;
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', v_function);
  END LOOP;
END;
$$;

DO $$
DECLARE
  v_function regprocedure;
  v_definition text;
  v_updated text;
BEGIN
  FOR v_function IN
    SELECT function_name::regprocedure
    FROM (VALUES
      ('public.delete_workspace_products()'),
      ('public.validate_provider_intent_order_pricing()'),
      ('public.post_order_financial_ledger_transaction(uuid)'),
      ('public.create_payment_intent(uuid,text,text,text,timestamptz,uuid)'),
      ('public.post_financial_ledger_transaction(uuid,text,text,uuid,text,jsonb,uuid)')
    ) AS functions(function_name)
  LOOP
    v_definition := pg_get_functiondef(v_function);
    IF v_function = 'public.delete_workspace_products()'::regprocedure THEN
      v_updated := regexp_replace(
        v_definition,
        $permission$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*v_org,\s*ARRAY\['owner'::public\.app_role,\s*'manager'::public\.app_role\]\s*\)$permission$,
        'NOT public.has_org_permission(auth.uid(), v_org, ''products'', ''delete'')',
        'g'
      );
    ELSIF v_function = 'public.validate_provider_intent_order_pricing()'::regprocedure THEN
      v_updated := regexp_replace(
        v_definition,
        $permission$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*NEW\.organization_id,\s*ARRAY\['owner'::public\.app_role,\s*'manager'::public\.app_role\]::public\.app_role\[\]\s*\)$permission$,
        'NOT public.has_org_permission(auth.uid(), NEW.organization_id, ''pos'', ''approve'')',
        'g'
      );
    ELSIF v_function = 'public.post_order_financial_ledger_transaction(uuid)'::regprocedure THEN
      v_updated := regexp_replace(
        v_definition,
        $permission$NOT public\.has_org_role\(\s*auth\.uid\(\),\s*v_order\.organization_id,\s*ARRAY\['owner'(?:::public\.app_role)?,\s*'manager'(?:::public\.app_role)?,\s*'cashier'(?:::public\.app_role)?,\s*'staff'(?:::public\.app_role)?\](?:::public\.app_role\[\])?\s*\)$permission$,
        'NOT public.has_org_permission(auth.uid(), v_order.organization_id, ''pos'', ''approve'')',
        'g'
      );
    ELSIF v_function = 'public.create_payment_intent(uuid,text,text,text,timestamptz,uuid)'::regprocedure THEN
      v_updated := regexp_replace(
        v_definition,
        $permission$NOT public\.has_org_role\(\s*v_uid,\s*v_order\.organization_id,\s*ARRAY\['owner'(?:::public\.app_role)?,\s*'manager'(?:::public\.app_role)?,\s*'cashier'(?:::public\.app_role)?\](?:::public\.app_role\[\])?\s*\)$permission$,
        'NOT public.has_org_permission(v_uid, v_order.organization_id, ''pos'', ''create'')',
        'g'
      );
    ELSE
      v_updated := regexp_replace(
        v_definition,
        $permission$NOT public\.has_org_role\(\s*v_uid,\s*_organization_id,\s*ARRAY\['owner'::public\.app_role,\s*'manager'::public\.app_role\]\s*\)$permission$,
        '(NOT public.has_org_permission(v_uid, _organization_id, ''financials'', ''approve'') AND NOT public.has_org_permission(v_uid, _organization_id, ''accounting'', ''create'') AND NOT public.has_org_permission(v_uid, _organization_id, ''accounting'', ''approve''))',
        'g'
      );
    END IF;

    IF v_updated = v_definition THEN
      RAISE EXCEPTION 'Could not update the permission check in %', v_function;
    END IF;
    EXECUTE v_updated;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_used_access_profile_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.organization_members
     WHERE access_profile_id = OLD.id AND organization_id = OLD.organization_id
  ) OR EXISTS (
    SELECT 1 FROM public.organization_invites
     WHERE access_profile_id = OLD.id AND organization_id = OLD.organization_id
       AND accepted_at IS NULL AND revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Reassign members and pending invitations before deleting this access profile'
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_used_access_profile_delete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS prevent_used_access_profile_delete ON public.organization_access_profiles;
CREATE TRIGGER prevent_used_access_profile_delete
  BEFORE DELETE ON public.organization_access_profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_used_access_profile_delete();
