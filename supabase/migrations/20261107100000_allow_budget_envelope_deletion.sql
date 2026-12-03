ALTER TABLE public.budget_allocations
  DROP CONSTRAINT IF EXISTS budget_allocations_organization_id_envelope_id_fkey;

ALTER TABLE public.budget_allocations
  ADD CONSTRAINT budget_allocations_organization_id_envelope_id_fkey
  FOREIGN KEY (organization_id, envelope_id)
  REFERENCES public.budget_envelopes(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.budget_expense_allocations
  DROP CONSTRAINT IF EXISTS budget_expense_allocations_organization_id_envelope_id_fkey;

ALTER TABLE public.budget_expense_allocations
  ADD CONSTRAINT budget_expense_allocations_organization_id_envelope_id_fkey
  FOREIGN KEY (organization_id, envelope_id)
  REFERENCES public.budget_envelopes(organization_id, id)
  ON DELETE CASCADE;
