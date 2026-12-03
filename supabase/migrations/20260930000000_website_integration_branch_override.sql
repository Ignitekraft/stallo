ALTER TABLE public.website_integrations
  ADD COLUMN IF NOT EXISTS inventory_deduction_branches text[] NOT NULL DEFAULT ARRAY[]::text[];

CREATE INDEX IF NOT EXISTS idx_website_integrations_inventory_deduction_branches
  ON public.website_integrations USING GIN (inventory_deduction_branches);
