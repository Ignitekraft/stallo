ALTER TABLE public.organization_settings
  ADD COLUMN IF NOT EXISTS stock_healthy_threshold integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS stock_low_threshold integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS stock_danger_threshold integer NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_orders_created_by ON public.orders (created_by);
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON public.orders (customer_id);