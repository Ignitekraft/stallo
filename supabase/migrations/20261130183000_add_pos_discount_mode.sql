ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS pos_discount_mode text NOT NULL DEFAULT 'AMOUNT'
  CHECK (pos_discount_mode IN ('AMOUNT', 'PERCENT'));

NOTIFY pgrst, 'reload schema';
