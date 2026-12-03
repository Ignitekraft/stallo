CREATE TABLE public.accounting_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
  system_key text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, system_key)
);

CREATE TABLE public.accounting_journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  entry_date date NOT NULL DEFAULT current_date,
  source_type text NOT NULL,
  source_id uuid,
  branch_name text NOT NULL DEFAULT 'Main',
  description text NOT NULL,
  status text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  cost_of_goods_complete boolean NOT NULL DEFAULT true,
  reversal_of uuid REFERENCES public.accounting_journals(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, source_type, source_id),
  UNIQUE (reversal_of),
  UNIQUE (organization_id, id)
);

CREATE TABLE public.accounting_journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  journal_id uuid NOT NULL,
  account_id uuid NOT NULL,
  description text,
  debit numeric(14, 2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14, 2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
  FOREIGN KEY (organization_id, journal_id)
    REFERENCES public.accounting_journals(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, account_id)
    REFERENCES public.accounting_accounts(organization_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.accounting_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  branch_name text NOT NULL DEFAULT 'Main',
  expense_date date NOT NULL DEFAULT current_date,
  vendor text,
  description text NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  expense_account_id uuid NOT NULL,
  paid_from_account_id uuid,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'VOID')),
  settlement_status text NOT NULL DEFAULT 'OPEN' CHECK (settlement_status IN ('OPEN', 'PARTIAL', 'PAID')),
  amount_paid numeric(14, 2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  journal_id uuid,
  created_by uuid,
  posted_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, expense_account_id)
    REFERENCES public.accounting_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, paid_from_account_id)
    REFERENCES public.accounting_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, journal_id)
    REFERENCES public.accounting_journals(organization_id, id) ON DELETE RESTRICT,
  CHECK (amount_paid <= amount),
  CHECK ((settlement_status = 'OPEN' AND amount_paid = 0) OR (settlement_status = 'PARTIAL' AND amount_paid > 0 AND amount_paid < amount) OR (settlement_status = 'PAID' AND amount_paid = amount))
);

CREATE TABLE public.accounting_expense_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  expense_id uuid NOT NULL,
  payment_date date NOT NULL DEFAULT current_date,
  paid_from_account_id uuid NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  journal_id uuid NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, expense_id)
    REFERENCES public.accounting_expenses(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, paid_from_account_id)
    REFERENCES public.accounting_accounts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, journal_id)
    REFERENCES public.accounting_journals(organization_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.hr_employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  organization_member_id uuid REFERENCES public.organization_members(id) ON DELETE SET NULL,
  employee_number text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  work_email text,
  phone text,
  department text,
  job_title text,
  branch_name text NOT NULL DEFAULT 'Main',
  employment_type text NOT NULL DEFAULT 'FULL_TIME' CHECK (employment_type IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'TEMPORARY')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_LEAVE', 'INACTIVE')),
  hire_date date NOT NULL DEFAULT current_date,
  end_date date,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_number),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, organization_member_id)
);

CREATE TABLE public.hr_compensation (
  employee_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  base_salary numeric(14, 2) NOT NULL CHECK (base_salary >= 0),
  pay_frequency text NOT NULL DEFAULT 'MONTHLY' CHECK (pay_frequency IN ('MONTHLY', 'WEEKLY', 'BIWEEKLY')),
  tax_state text,
  tax_identification_number text,
  pension_pin text,
  pension_enrolled boolean NOT NULL DEFAULT true,
  nhf_enrolled boolean NOT NULL DEFAULT false,
  effective_from date NOT NULL DEFAULT current_date,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES public.hr_employees(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE public.hr_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  attendance_date date NOT NULL DEFAULT current_date,
  clock_in timestamptz,
  clock_out timestamptz,
  status text NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT', 'ABSENT', 'LATE', 'REMOTE', 'LEAVE')),
  notes text,
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id, attendance_date),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES public.hr_employees(organization_id, id) ON DELETE CASCADE,
  CHECK (clock_out IS NULL OR clock_in IS NULL OR clock_out >= clock_in)
);

CREATE TABLE public.hr_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  leave_type text NOT NULL CHECK (leave_type IN ('ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'OTHER')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED', 'CANCELLED')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES public.hr_employees(organization_id, id) ON DELETE CASCADE,
  CHECK (end_date >= start_date)
);

CREATE TABLE public.hr_payroll_settings (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  jurisdiction text NOT NULL DEFAULT 'NG',
  pay_frequency text NOT NULL DEFAULT 'MONTHLY' CHECK (pay_frequency IN ('MONTHLY', 'WEEKLY', 'BIWEEKLY')),
  statutory_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  rules_version text,
  rules_effective_from date,
  rules_source_url text,
  confirmed_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.hr_payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  pay_date date,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'PAID', 'VOID')),
  currency text NOT NULL DEFAULT 'NGN',
  gross_total numeric(14, 2) NOT NULL DEFAULT 0,
  employee_deductions_total numeric(14, 2) NOT NULL DEFAULT 0,
  employer_cost_total numeric(14, 2) NOT NULL DEFAULT 0,
  net_total numeric(14, 2) NOT NULL DEFAULT 0,
  journal_id uuid,
  created_by uuid,
  approved_by uuid,
  paid_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, period_start, period_end),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, journal_id)
    REFERENCES public.accounting_journals(organization_id, id) ON DELETE RESTRICT,
  CHECK (period_end >= period_start)
);

CREATE TABLE public.hr_payroll_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  payroll_run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  gross_pay numeric(14, 2) NOT NULL CHECK (gross_pay >= 0),
  paye numeric(14, 2) NOT NULL DEFAULT 0 CHECK (paye >= 0),
  employee_pension numeric(14, 2) NOT NULL DEFAULT 0 CHECK (employee_pension >= 0),
  nhf numeric(14, 2) NOT NULL DEFAULT 0 CHECK (nhf >= 0),
  other_deductions numeric(14, 2) NOT NULL DEFAULT 0 CHECK (other_deductions >= 0),
  employer_pension numeric(14, 2) NOT NULL DEFAULT 0 CHECK (employer_pension >= 0),
  net_pay numeric(14, 2) NOT NULL CHECK (net_pay >= 0),
  calculation_details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payroll_run_id, employee_id),
  FOREIGN KEY (organization_id, payroll_run_id)
    REFERENCES public.hr_payroll_runs(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, employee_id)
    REFERENCES public.hr_employees(organization_id, id) ON DELETE RESTRICT,
  CHECK (net_pay = gross_pay - paye - employee_pension - nhf - other_deductions)
);

CREATE INDEX idx_accounting_journals_org_date ON public.accounting_journals(organization_id, entry_date DESC);
CREATE INDEX idx_accounting_journal_lines_journal ON public.accounting_journal_lines(organization_id, journal_id);
CREATE INDEX idx_accounting_expenses_org_date ON public.accounting_expenses(organization_id, expense_date DESC);
CREATE INDEX idx_accounting_expense_payments_expense ON public.accounting_expense_payments(organization_id, expense_id);
CREATE INDEX idx_hr_employees_org_status ON public.hr_employees(organization_id, status);
CREATE INDEX idx_hr_attendance_org_date ON public.hr_attendance(organization_id, attendance_date DESC);
CREATE INDEX idx_hr_leave_requests_org_status ON public.hr_leave_requests(organization_id, status, start_date);
CREATE INDEX idx_hr_payroll_runs_org_period ON public.hr_payroll_runs(organization_id, period_start DESC);
CREATE INDEX idx_hr_payroll_items_org_run ON public.hr_payroll_items(organization_id, payroll_run_id);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'accounting_accounts', 'accounting_journals', 'accounting_journal_lines',
    'accounting_expenses', 'accounting_expense_payments', 'hr_employees', 'hr_compensation', 'hr_attendance',
    'hr_leave_requests', 'hr_payroll_settings', 'hr_payroll_runs', 'hr_payroll_items'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
  END LOOP;
END $$;

CREATE POLICY "org members read accounting accounts" ON public.accounting_accounts
  FOR SELECT TO authenticated USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY "managers read accounting journals" ON public.accounting_journals
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "managers read accounting journal lines" ON public.accounting_journal_lines
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "managers manage accounting expenses" ON public.accounting_expenses
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "managers read accounting expense payments" ON public.accounting_expense_payments
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "managers read HR employees" ON public.hr_employees
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "managers manage HR employees" ON public.hr_employees
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "employees read own HR record" ON public.hr_employees
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.organization_members m
    WHERE m.id = organization_member_id AND m.organization_id = hr_employees.organization_id AND m.user_id = auth.uid()
  ));

CREATE POLICY "managers manage HR compensation" ON public.hr_compensation
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "employees read own HR attendance" ON public.hr_attendance
  FOR SELECT TO authenticated
  USING (
    public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
    OR EXISTS (
      SELECT 1 FROM public.hr_employees e
      JOIN public.organization_members m ON m.id = e.organization_member_id
      WHERE e.id = employee_id AND e.organization_id = hr_attendance.organization_id AND m.user_id = auth.uid()
    )
  );
CREATE POLICY "managers manage HR attendance" ON public.hr_attendance
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "employees read own HR leave" ON public.hr_leave_requests
  FOR SELECT TO authenticated
  USING (
    public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
    OR EXISTS (
      SELECT 1 FROM public.hr_employees e
      JOIN public.organization_members m ON m.id = e.organization_member_id
      WHERE e.id = employee_id AND e.organization_id = hr_leave_requests.organization_id AND m.user_id = auth.uid()
    )
  );
CREATE POLICY "employees request own HR leave" ON public.hr_leave_requests
  FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.hr_employees e
    JOIN public.organization_members m ON m.id = e.organization_member_id
    WHERE e.id = employee_id AND e.organization_id = hr_leave_requests.organization_id AND m.user_id = auth.uid()
      AND hr_leave_requests.status = 'PENDING'
      AND hr_leave_requests.reviewed_by IS NULL
      AND hr_leave_requests.reviewed_at IS NULL
  ));
CREATE POLICY "managers manage HR leave" ON public.hr_leave_requests
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "managers manage payroll settings" ON public.hr_payroll_settings
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "managers read payroll runs" ON public.hr_payroll_runs
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "managers read payroll items" ON public.hr_payroll_items
  FOR SELECT TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
CREATE POLICY "employees read own payroll items" ON public.hr_payroll_items
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.hr_employees e
    JOIN public.organization_members m ON m.id = e.organization_member_id
    WHERE e.id = employee_id AND e.organization_id = hr_payroll_items.organization_id AND m.user_id = auth.uid()
  ));

CREATE TRIGGER accounting_expenses_updated_at BEFORE UPDATE ON public.accounting_expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER hr_employees_updated_at BEFORE UPDATE ON public.hr_employees
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER hr_attendance_updated_at BEFORE UPDATE ON public.hr_attendance
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER hr_leave_requests_updated_at BEFORE UPDATE ON public.hr_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER hr_payroll_runs_updated_at BEFORE UPDATE ON public.hr_payroll_runs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.hr_payroll_settings (organization_id)
SELECT id FROM public.organizations
ON CONFLICT (organization_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.seed_accounting_accounts(_organization_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.accounting_accounts (organization_id, code, name, account_type, system_key)
  VALUES
    (_organization_id, '1000', 'Cash on hand', 'ASSET', 'cash'),
    (_organization_id, '1010', 'Payment clearing', 'ASSET', 'payment_clearing'),
    (_organization_id, '1100', 'Accounts receivable', 'ASSET', 'accounts_receivable'),
    (_organization_id, '1200', 'Inventory', 'ASSET', 'inventory'),
    (_organization_id, '2000', 'VAT payable', 'LIABILITY', 'vat_payable'),
    (_organization_id, '2010', 'Accounts payable', 'LIABILITY', 'accounts_payable'),
    (_organization_id, '2100', 'PAYE payable', 'LIABILITY', 'paye_payable'),
    (_organization_id, '2110', 'Employee pension payable', 'LIABILITY', 'employee_pension_payable'),
    (_organization_id, '2120', 'NHF payable', 'LIABILITY', 'nhf_payable'),
    (_organization_id, '2130', 'Employer pension payable', 'LIABILITY', 'employer_pension_payable'),
    (_organization_id, '3000', 'Opening balance equity', 'EQUITY', 'opening_equity'),
    (_organization_id, '4000', 'Sales revenue', 'REVENUE', 'sales_revenue'),
    (_organization_id, '5000', 'Cost of goods sold', 'EXPENSE', 'cost_of_goods_sold'),
    (_organization_id, '6000', 'Salaries and wages', 'EXPENSE', 'salaries'),
    (_organization_id, '6010', 'Employer statutory contributions', 'EXPENSE', 'employer_contributions'),
    (_organization_id, '6990', 'Other operating expenses', 'EXPENSE', 'other_expenses')
  ON CONFLICT (organization_id, system_key) DO NOTHING;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_accounting_accounts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_accounting_accounts(uuid) TO service_role;

DO $$
DECLARE
  org_id uuid;
BEGIN
  FOR org_id IN SELECT id FROM public.organizations LOOP
    PERFORM public.seed_accounting_accounts(org_id);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.seed_accounts_for_new_organization()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.seed_accounting_accounts(NEW.id);
  INSERT INTO public.hr_payroll_settings (organization_id)
  VALUES (NEW.id)
  ON CONFLICT (organization_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER seed_finance_and_payroll_for_org
  AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.seed_accounts_for_new_organization();

CREATE OR REPLACE FUNCTION public.post_accounting_expense(
  _expense_date date,
  _branch_name text,
  _vendor text,
  _description text,
  _amount numeric,
  _expense_account_id uuid,
  _paid_from_account_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_expense_id uuid;
  v_journal_id uuid := gen_random_uuid();
  v_credit_account uuid;
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can post expenses';
  END IF;
  IF _amount IS NULL OR _amount <= 0 OR _amount <> round(_amount, 2) THEN
    RAISE EXCEPTION 'Expense amount must be positive and limited to two decimal places';
  END IF;
  IF NULLIF(trim(_description), '') IS NULL THEN
    RAISE EXCEPTION 'Expense description is required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.accounting_accounts
    WHERE id = _expense_account_id AND organization_id = v_org AND account_type = 'EXPENSE' AND is_active
  ) THEN
    RAISE EXCEPTION 'Choose an active expense account in this organization';
  END IF;
  IF _paid_from_account_id IS NULL THEN
    SELECT id INTO v_credit_account FROM public.accounting_accounts
    WHERE organization_id = v_org AND system_key = 'accounts_payable';
  ELSE
    SELECT id INTO v_credit_account FROM public.accounting_accounts
    WHERE id = _paid_from_account_id AND organization_id = v_org
      AND system_key IN ('cash', 'payment_clearing') AND is_active;
  END IF;
  IF v_credit_account IS NULL THEN
    RAISE EXCEPTION 'Choose an active payment account or accounts payable';
  END IF;
  IF _paid_from_account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.accounting_accounts
    WHERE id = _paid_from_account_id AND organization_id = v_org
      AND system_key IN ('cash', 'payment_clearing') AND is_active
  ) THEN
    RAISE EXCEPTION 'Choose an active asset account in this organization';
  END IF;

  INSERT INTO public.accounting_expenses (
    organization_id, branch_name, expense_date, vendor, description, amount,
    expense_account_id, paid_from_account_id, status, settlement_status, amount_paid, created_by, posted_by
  ) VALUES (
    v_org, COALESCE(NULLIF(trim(_branch_name), ''), 'Main'), COALESCE(_expense_date, current_date),
    NULLIF(trim(_vendor), ''), trim(_description), _amount,
    _expense_account_id, _paid_from_account_id, 'POSTED',
    CASE WHEN _paid_from_account_id IS NULL THEN 'OPEN' ELSE 'PAID' END,
    CASE WHEN _paid_from_account_id IS NULL THEN 0 ELSE _amount END,
    v_uid, v_uid
  ) RETURNING id INTO v_expense_id;

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name, description, created_by
  ) VALUES (
    v_journal_id, v_org, COALESCE(_expense_date, current_date), 'EXPENSE', v_expense_id,
    COALESCE(NULLIF(trim(_branch_name), ''), 'Main'), trim(_description), v_uid
  );
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, description, debit)
  VALUES (v_org, v_journal_id, _expense_account_id, trim(_description), _amount);
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, description, credit)
  VALUES (v_org, v_journal_id, v_credit_account, trim(_description), _amount);
  UPDATE public.accounting_expenses SET journal_id = v_journal_id WHERE id = v_expense_id;
  RETURN v_expense_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.post_accounting_expense(date, text, text, text, numeric, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_accounting_expense(date, text, text, text, numeric, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_accounting_expense_payment(
  _expense_id uuid,
  _payment_date date,
  _paid_from_account_id uuid,
  _amount numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_expense public.accounting_expenses;
  v_payable_account uuid;
  v_journal_id uuid := gen_random_uuid();
  v_payment_id uuid := gen_random_uuid();
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can pay expenses';
  END IF;
  IF _amount IS NULL OR _amount <= 0 OR _amount <> round(_amount, 2) THEN
    RAISE EXCEPTION 'Payment amount must be positive and limited to two decimal places';
  END IF;
  SELECT * INTO v_expense FROM public.accounting_expenses
  WHERE id = _expense_id AND organization_id = v_org AND status = 'POSTED'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted expense not found'; END IF;
  IF _amount > v_expense.amount - v_expense.amount_paid THEN
    RAISE EXCEPTION 'Payment exceeds the outstanding expense balance';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.accounting_accounts
    WHERE id = _paid_from_account_id AND organization_id = v_org
      AND system_key IN ('cash', 'payment_clearing') AND is_active
  ) THEN
    RAISE EXCEPTION 'Choose an active asset account in this organization';
  END IF;
  SELECT id INTO v_payable_account FROM public.accounting_accounts
  WHERE organization_id = v_org AND system_key = 'accounts_payable';
  IF v_payable_account IS NULL THEN RAISE EXCEPTION 'Accounts payable is not configured'; END IF;

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name, description, created_by
  ) VALUES (
    v_journal_id, v_org, COALESCE(_payment_date, current_date), 'EXPENSE_PAYMENT', v_payment_id,
    v_expense.branch_name, 'Payment for ' || v_expense.description, v_uid
  );
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, debit)
  VALUES (v_org, v_journal_id, v_payable_account, _amount);
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, credit)
  VALUES (v_org, v_journal_id, _paid_from_account_id, _amount);

  INSERT INTO public.accounting_expense_payments (
    id, organization_id, expense_id, payment_date, paid_from_account_id, amount, journal_id, created_by
  ) VALUES (
    v_payment_id, v_org, v_expense.id, COALESCE(_payment_date, current_date), _paid_from_account_id, _amount, v_journal_id, v_uid
  );
  UPDATE public.accounting_expenses
    SET amount_paid = amount_paid + _amount,
        settlement_status = CASE WHEN amount_paid + _amount = amount THEN 'PAID' ELSE 'PARTIAL' END,
        paid_from_account_id = _paid_from_account_id
    WHERE id = v_expense.id;
  RETURN v_payment_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.post_accounting_expense_payment(uuid, date, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_accounting_expense_payment(uuid, date, uuid, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_unpaid_accounting_expense(_expense_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_expense public.accounting_expenses;
  v_original public.accounting_journals;
  v_line record;
  v_reversal_id uuid;
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can void expenses';
  END IF;
  SELECT * INTO v_expense FROM public.accounting_expenses
  WHERE id = _expense_id AND organization_id = v_org
  FOR UPDATE;
  IF NOT FOUND OR v_expense.status <> 'POSTED' THEN RAISE EXCEPTION 'Posted expense not found'; END IF;
  IF v_expense.amount_paid <> 0 THEN RAISE EXCEPTION 'Only unpaid expenses can be voided'; END IF;
  SELECT * INTO v_original FROM public.accounting_journals
  WHERE id = v_expense.journal_id AND organization_id = v_org AND status = 'POSTED'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The expense journal cannot be reversed'; END IF;

  v_reversal_id := gen_random_uuid();
  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name,
    description, status, reversal_of, created_by
  ) VALUES (
    v_reversal_id, v_org, current_date, 'EXPENSE_REVERSAL', v_original.id, v_expense.branch_name,
    'Void expense: ' || v_expense.description, 'POSTED', v_original.id, v_uid
  );

  FOR v_line IN
    SELECT account_id, description, debit, credit
    FROM public.accounting_journal_lines
    WHERE organization_id = v_org AND journal_id = v_original.id
  LOOP
    INSERT INTO public.accounting_journal_lines (
      organization_id, journal_id, account_id, description, debit, credit
    ) VALUES (
      v_org, v_reversal_id, v_line.account_id, v_line.description, v_line.credit, v_line.debit
    );
  END LOOP;

  UPDATE public.accounting_journals SET status = 'REVERSED' WHERE id = v_original.id;
  UPDATE public.accounting_expenses SET status = 'VOID' WHERE id = v_expense.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.void_unpaid_accounting_expense(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_unpaid_accounting_expense(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_order_accounting(_order_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_org uuid;
  v_journal_id uuid := gen_random_uuid();
  v_revenue numeric(14, 2);
  v_tax numeric(14, 2);
  v_total_cost numeric(14, 2);
  v_cost_count integer;
  v_total_items integer;
  v_debit_account uuid;
  v_revenue_account uuid;
  v_tax_account uuid;
  v_cogs_account uuid;
  v_inventory_account uuid;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status NOT IN ('PAID', 'DEBT') THEN RETURN NULL; END IF;
  v_org := v_order.organization_id;

  IF EXISTS (
    SELECT 1 FROM public.accounting_journals
    WHERE organization_id = v_org AND source_type = 'ORDER_SALE' AND source_id = _order_id
  ) THEN RETURN NULL; END IF;

  SELECT id INTO v_revenue_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'sales_revenue';
  SELECT id INTO v_tax_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'vat_payable';
  SELECT id INTO v_cogs_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'cost_of_goods_sold';
  SELECT id INTO v_inventory_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'inventory';
  IF v_revenue_account IS NULL OR v_tax_account IS NULL OR v_cogs_account IS NULL OR v_inventory_account IS NULL THEN
    RAISE EXCEPTION 'Accounting chart of accounts is incomplete for this organization';
  END IF;

  IF v_order.status = 'DEBT' THEN
    SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'accounts_receivable';
  ELSIF upper(COALESCE(v_order.payment_method, '')) = 'CASH' THEN
    SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'cash';
  ELSE
    SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'payment_clearing';
  END IF;
  IF v_debit_account IS NULL THEN RAISE EXCEPTION 'Accounting payment account is missing'; END IF;

  v_tax := COALESCE(v_order.tax, 0);
  v_revenue := v_order.total_amount - v_tax;
  IF v_order.total_amount < 0 OR v_tax < 0 OR v_revenue < 0 THEN
    RAISE EXCEPTION 'Order amounts are invalid for accounting';
  END IF;

  SELECT COUNT(*) INTO v_total_items FROM public.order_items WHERE order_id = _order_id;
  SELECT COUNT(unit_cost), COALESCE(SUM(quantity * unit_cost), 0)
    INTO v_cost_count, v_total_cost
  FROM public.stock_movements
  WHERE reference_id = _order_id::text AND type = 'OUT';

  IF v_order.total_amount = 0 AND v_total_cost = 0 THEN RETURN NULL; END IF;

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name, description, created_by, cost_of_goods_complete
  ) VALUES (
    v_journal_id, v_org, v_order.created_at::date, 'ORDER_SALE', _order_id,
    v_order.branch_name, 'Sale ' || COALESCE(v_order.reference_id, _order_id::text),
    v_order.created_by, v_cost_count = v_total_items AND v_total_items > 0
  );

  IF v_order.total_amount > 0 THEN
    INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, debit)
    VALUES (v_org, v_journal_id, v_debit_account, v_order.total_amount);
  END IF;
  IF v_revenue > 0 THEN
    INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, credit)
    VALUES (v_org, v_journal_id, v_revenue_account, v_revenue);
  END IF;
  IF v_tax > 0 THEN
    INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, credit)
    VALUES (v_org, v_journal_id, v_tax_account, v_tax);
  END IF;
  IF v_cost_count = v_total_items AND v_total_items > 0 AND v_total_cost > 0 THEN
    INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, debit)
    VALUES (v_org, v_journal_id, v_cogs_account, v_total_cost);
    INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, credit)
    VALUES (v_org, v_journal_id, v_inventory_account, v_total_cost);
  END IF;
  RETURN v_journal_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.post_order_accounting(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.post_paid_order_accounting_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'PAID' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    PERFORM public.post_order_accounting(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER post_paid_order_accounting
  AFTER INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.post_paid_order_accounting_trigger();

CREATE OR REPLACE FUNCTION public.post_credit_order_accounting_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.order_id IS NOT NULL THEN PERFORM public.post_order_accounting(NEW.order_id); END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER post_credit_order_accounting
  AFTER INSERT ON public.customer_debts
  FOR EACH ROW EXECUTE FUNCTION public.post_credit_order_accounting_trigger();

CREATE OR REPLACE FUNCTION public.post_debt_payment_accounting_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debt public.customer_debts;
  v_org uuid;
  v_debit_account uuid;
  v_receivable_account uuid;
  v_journal_id uuid := gen_random_uuid();
BEGIN
  SELECT * INTO v_debt FROM public.customer_debts WHERE id = NEW.debt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer debt not found for payment accounting'; END IF;
  v_org := v_debt.organization_id;
  IF upper(NEW.payment_method) = 'CASH' THEN
    SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'cash';
  ELSE
    SELECT id INTO v_debit_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'payment_clearing';
  END IF;
  SELECT id INTO v_receivable_account FROM public.accounting_accounts WHERE organization_id = v_org AND system_key = 'accounts_receivable';
  IF v_debit_account IS NULL OR v_receivable_account IS NULL THEN
    RAISE EXCEPTION 'Accounting receivables or payment account is missing';
  END IF;

  INSERT INTO public.accounting_journals (
    id, organization_id, entry_date, source_type, source_id, branch_name, description, created_by
  ) VALUES (
    v_journal_id, v_org, NEW.created_at::date, 'DEBT_PAYMENT', NEW.id,
    v_debt.branch_name, 'Customer receivable payment', NEW.created_by
  );
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, debit)
  VALUES (v_org, v_journal_id, v_debit_account, NEW.amount);
  INSERT INTO public.accounting_journal_lines (organization_id, journal_id, account_id, credit)
  VALUES (v_org, v_journal_id, v_receivable_account, NEW.amount);
  RETURN NEW;
END;
$$;

CREATE TRIGGER post_debt_payment_accounting
  AFTER INSERT ON public.debt_payments
  FOR EACH ROW EXECUTE FUNCTION public.post_debt_payment_accounting_trigger();

CREATE OR REPLACE FUNCTION public.create_hr_employee(
  _employee_number text,
  _first_name text,
  _last_name text,
  _work_email text,
  _phone text,
  _department text,
  _job_title text,
  _branch_name text,
  _employment_type text,
  _hire_date date,
  _organization_member_id uuid,
  _base_salary numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_employee_id uuid;
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners and managers can add employees';
  END IF;
  IF NULLIF(trim(_employee_number), '') IS NULL OR NULLIF(trim(_first_name), '') IS NULL OR NULLIF(trim(_last_name), '') IS NULL THEN
    RAISE EXCEPTION 'Employee number, first name, and last name are required';
  END IF;
  IF _base_salary IS NULL OR _base_salary < 0 OR _base_salary <> round(_base_salary, 2) THEN
    RAISE EXCEPTION 'Base salary must be non-negative and limited to two decimal places';
  END IF;
  IF _employment_type NOT IN ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'TEMPORARY') THEN
    RAISE EXCEPTION 'Choose a valid employment type';
  END IF;
  IF _organization_member_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE id = _organization_member_id AND organization_id = v_org
  ) THEN
    RAISE EXCEPTION 'Linked team member must belong to this organization';
  END IF;

  INSERT INTO public.hr_employees (
    organization_id, organization_member_id, employee_number, first_name, last_name,
    work_email, phone, department, job_title, branch_name, employment_type, hire_date, created_by
  ) VALUES (
    v_org, _organization_member_id, trim(_employee_number), trim(_first_name), trim(_last_name),
    NULLIF(trim(_work_email), ''), NULLIF(trim(_phone), ''), NULLIF(trim(_department), ''),
    NULLIF(trim(_job_title), ''), COALESCE(NULLIF(trim(_branch_name), ''), 'Main'),
    _employment_type, COALESCE(_hire_date, current_date), v_uid
  ) RETURNING id INTO v_employee_id;

  INSERT INTO public.hr_compensation (
    employee_id, organization_id, base_salary, pay_frequency, updated_by
  ) VALUES (
    v_employee_id, v_org, _base_salary, 'MONTHLY', v_uid
  );
  RETURN v_employee_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_hr_employee(text, text, text, text, text, text, text, text, text, date, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_hr_employee(text, text, text, text, text, text, text, text, text, date, uuid, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_hr_clock(_employee_id uuid, _action text)
RETURNS public.hr_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid := public.current_user_org();
  v_uid uuid := auth.uid();
  v_employee public.hr_employees;
  v_attendance public.hr_attendance;
  v_clock_time timestamptz := clock_timestamp();
BEGIN
  IF _action NOT IN ('CLOCK_IN', 'CLOCK_OUT') THEN RAISE EXCEPTION 'Invalid clock action'; END IF;
  SELECT * INTO v_employee FROM public.hr_employees
    WHERE id = _employee_id AND organization_id = v_org AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Active employee record not found'; END IF;
  IF NOT public.has_org_role(v_uid, v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
    AND NOT EXISTS (
      SELECT 1 FROM public.organization_members
      WHERE id = v_employee.organization_member_id AND user_id = v_uid AND organization_id = v_org
    ) THEN
    RAISE EXCEPTION 'Employees can only record their own attendance';
  END IF;

  IF _action = 'CLOCK_IN' THEN
    INSERT INTO public.hr_attendance (organization_id, employee_id, attendance_date, clock_in, status, recorded_by)
    VALUES (v_org, _employee_id, current_date, v_clock_time, 'PRESENT', v_uid)
    ON CONFLICT (organization_id, employee_id, attendance_date) DO UPDATE
      SET clock_in = CASE WHEN hr_attendance.clock_in IS NULL THEN EXCLUDED.clock_in ELSE hr_attendance.clock_in END,
          status = CASE WHEN hr_attendance.status = 'ABSENT' THEN 'PRESENT' ELSE hr_attendance.status END,
          recorded_by = EXCLUDED.recorded_by
    RETURNING * INTO v_attendance;
    IF v_attendance.clock_in <> v_clock_time THEN
      RAISE EXCEPTION 'Attendance has already been recorded for today';
    END IF;
  ELSE
    UPDATE public.hr_attendance SET clock_out = now(), updated_at = now()
    WHERE organization_id = v_org AND employee_id = _employee_id AND attendance_date = current_date
      AND clock_in IS NOT NULL AND clock_out IS NULL
    RETURNING * INTO v_attendance;
    IF NOT FOUND THEN RAISE EXCEPTION 'Clock in before recording clock out'; END IF;
  END IF;
  RETURN v_attendance;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_hr_clock(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_hr_clock(uuid, text) TO authenticated;
