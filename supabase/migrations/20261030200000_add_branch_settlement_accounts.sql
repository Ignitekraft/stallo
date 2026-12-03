ALTER TABLE public.provider_subaccounts
  ADD COLUMN IF NOT EXISTS branch_id uuid NULL;

ALTER TABLE public.provider_subaccounts
  ADD CONSTRAINT provider_subaccounts_organization_branch_fkey
  FOREIGN KEY (organization_id, branch_id)
  REFERENCES public.branches (organization_id, id)
  ON DELETE RESTRICT;

ALTER TABLE public.provider_subaccounts
  DROP CONSTRAINT IF EXISTS provider_subaccounts_organization_id_provider_key;

ALTER TABLE public.provider_subaccounts
  ADD CONSTRAINT provider_subaccounts_organization_provider_branch_key
  UNIQUE NULLS NOT DISTINCT (organization_id, provider, branch_id);

CREATE INDEX IF NOT EXISTS provider_subaccounts_branch_idx
  ON public.provider_subaccounts (organization_id, branch_id, provider, status);

ALTER TABLE public.settlement_records
  ADD COLUMN IF NOT EXISTS branch_id uuid NULL;

ALTER TABLE public.settlement_records
  ADD CONSTRAINT settlement_records_organization_branch_fkey
  FOREIGN KEY (organization_id, branch_id)
  REFERENCES public.branches (organization_id, id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS settlement_records_branch_idx
  ON public.settlement_records (organization_id, branch_id, status, settled_at DESC);