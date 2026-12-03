
-- Enum for movement type
CREATE TYPE public.movement_type AS ENUM ('IN', 'OUT', 'ADJUSTMENT');
CREATE TYPE public.sync_status AS ENUM ('SUCCESS', 'FAILED', 'PENDING', 'RETRYING');

-- Products
CREATE TABLE public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  base_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'NGN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Inventory
CREATE TABLE public.inventory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL DEFAULT 'Main',
  current_stock INTEGER NOT NULL DEFAULT 0,
  reorder_point INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, branch_name)
);

-- Stock movements
CREATE TABLE public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL DEFAULT 'Main',
  type public.movement_type NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity <> 0),
  reason TEXT,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID
);

-- Sync logs
CREATE TABLE public.sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  operation TEXT NOT NULL,
  status public.sync_status NOT NULL,
  error_message TEXT,
  payload JSONB,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX idx_inventory_product ON public.inventory(product_id);
CREATE INDEX idx_movements_product ON public.stock_movements(product_id);
CREATE INDEX idx_movements_created_at ON public.stock_movements(created_at DESC);
CREATE INDEX idx_movements_type ON public.stock_movements(type);
CREATE INDEX idx_sync_logs_created ON public.sync_logs(created_at DESC);
CREATE INDEX idx_sync_logs_status ON public.sync_logs(status);

-- updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_products_updated BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_inventory_updated BEFORE UPDATE ON public.inventory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Stock movement engine: adjust inventory automatically
CREATE OR REPLACE FUNCTION public.apply_stock_movement()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  delta INTEGER;
BEGIN
  IF NEW.type = 'IN' THEN
    delta := ABS(NEW.quantity);
  ELSIF NEW.type = 'OUT' THEN
    delta := -ABS(NEW.quantity);
  ELSE
    delta := NEW.quantity; -- ADJUSTMENT can be +/-
  END IF;

  INSERT INTO public.inventory (product_id, branch_name, current_stock)
  VALUES (NEW.product_id, COALESCE(NEW.branch_name, 'Main'), delta)
  ON CONFLICT (product_id, branch_name)
  DO UPDATE SET current_stock = public.inventory.current_stock + delta,
                updated_at = now();

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_apply_stock_movement
AFTER INSERT ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION public.apply_stock_movement();

-- Auto-fill created_by
CREATE OR REPLACE FUNCTION public.set_created_by()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.created_by IS NULL THEN
    NEW.created_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_movements_created_by
BEFORE INSERT ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION public.set_created_by();

-- Enable RLS
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;

-- Policies: any authenticated user can manage inventory data
CREATE POLICY "auth read products" ON public.products FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write products" ON public.products FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update products" ON public.products FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete products" ON public.products FOR DELETE TO authenticated USING (true);

CREATE POLICY "auth read inventory" ON public.inventory FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write inventory" ON public.inventory FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update inventory" ON public.inventory FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete inventory" ON public.inventory FOR DELETE TO authenticated USING (true);

CREATE POLICY "auth read movements" ON public.stock_movements FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write movements" ON public.stock_movements FOR INSERT TO authenticated WITH CHECK (true);

CREATE POLICY "auth read sync" ON public.sync_logs FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write sync" ON public.sync_logs FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update sync" ON public.sync_logs FOR UPDATE TO authenticated USING (true);
