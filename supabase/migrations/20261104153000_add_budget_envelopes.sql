CREATE TABLE IF NOT EXISTS public.budget_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  code text NOT NULL CHECK (length(btrim(code)) > 0),
  allocation_type text NOT NULL CHECK (allocation_type IN ('percentage', 'fixed', 'manual')),
  allocation_value numeric(18, 2) NOT NULL DEFAULT 0 CHECK (allocation_value >= 0),
  budget_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (budget_amount >= 0),
  spent_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (spent_amount >= 0),
  color text NOT NULL DEFAULT '#d66c88' CHECK (length(btrim(color)) > 0),
  is_active boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name),
  UNIQUE (organization_id, code)
);

CREATE INDEX IF NOT EXISTS budget_envelopes_org_sort_idx
  ON public.budget_envelopes (organization_id, sort_order, is_active, name);

CREATE OR REPLACE FUNCTION public.touch_budget_envelope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS budget_envelopes_updated_at ON public.budget_envelopes;
CREATE TRIGGER budget_envelopes_updated_at
BEFORE UPDATE ON public.budget_envelopes
FOR EACH ROW EXECUTE FUNCTION public.touch_budget_envelope();

ALTER TABLE public.budget_envelopes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.budget_envelopes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budget_envelopes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budget_envelopes TO service_role;

CREATE POLICY budget_envelopes_org_read
  ON public.budget_envelopes FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY budget_envelopes_org_manage
  ON public.budget_envelopes FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

COMMENT ON TABLE public.budget_envelopes IS
  'Revenue envelope configuration for organization budgeting, allocation planning, and cash-flow review.';
COMMENT ON COLUMN public.budget_envelopes.allocation_type IS
  'Operating rule used to plan money for this envelope: percentage of eligible revenue, fixed amount, or manual allocation.';
COMMENT ON COLUMN public.budget_envelopes.budget_amount IS
  'Current working amount for the envelope for the active budgeting period.';
COMMENT ON COLUMN public.budget_envelopes.spent_amount IS
  'Actual or tracked spend assigned to this envelope in the period. This is a review field, not a ledger of record.';

CREATE TABLE public.budget_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  eligible_revenue numeric(18, 2) NOT NULL DEFAULT 0 CHECK (eligible_revenue >= 0),
  tracked_expenses numeric(18, 2) NOT NULL DEFAULT 0 CHECK (tracked_expenses >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, period_start, period_end),
  CHECK (period_end >= period_start)
);

CREATE INDEX budget_periods_org_dates_idx
  ON public.budget_periods (organization_id, period_start DESC, period_end DESC);

CREATE TABLE public.budget_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  budget_period_id uuid NOT NULL,
  envelope_id uuid NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('REVENUE_RULE', 'MANUAL', 'REVERSAL')),
  source_id uuid,
  amount numeric(18, 2) NOT NULL CHECK (amount <> 0),
  rule_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(rule_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, budget_period_id, envelope_id, source_type),
  FOREIGN KEY (organization_id, budget_period_id)
    REFERENCES public.budget_periods(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, envelope_id)
    REFERENCES public.budget_envelopes(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX budget_allocations_period_idx
  ON public.budget_allocations (organization_id, budget_period_id, envelope_id);

CREATE TABLE public.budget_expense_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  expense_id uuid NOT NULL,
  envelope_id uuid NOT NULL,
  amount numeric(18, 2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, expense_id, envelope_id),
  FOREIGN KEY (organization_id, expense_id)
    REFERENCES public.accounting_expenses(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, envelope_id)
    REFERENCES public.budget_envelopes(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX budget_expense_allocations_envelope_idx
  ON public.budget_expense_allocations (organization_id, envelope_id, created_at DESC);

ALTER TABLE public.budget_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_expense_allocations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.budget_periods, public.budget_allocations, public.budget_expense_allocations
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budget_periods, public.budget_allocations, public.budget_expense_allocations
  TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.budget_periods, public.budget_allocations, public.budget_expense_allocations
  TO service_role;

CREATE POLICY budget_periods_org_read ON public.budget_periods
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));
CREATE POLICY budget_periods_manager_manage ON public.budget_periods
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY budget_allocations_org_read ON public.budget_allocations
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));
CREATE POLICY budget_allocations_manager_manage ON public.budget_allocations
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY budget_expense_allocations_org_read ON public.budget_expense_allocations
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));
CREATE POLICY budget_expense_allocations_manager_manage ON public.budget_expense_allocations
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
