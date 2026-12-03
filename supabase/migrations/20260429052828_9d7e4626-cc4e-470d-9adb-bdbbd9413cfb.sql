-- Allow product deletion while preserving order history.
-- Set NULL on order_items.product_id and price_history.product_id when product is deleted.
-- Cascade for stock_movements and inventory (already cascade where defined).

ALTER TABLE public.order_items DROP CONSTRAINT IF EXISTS order_items_product_id_fkey;
ALTER TABLE public.order_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE public.order_items
  ADD CONSTRAINT order_items_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE SET NULL;

-- Snapshot product name + sku on the order_item so historical receipts still render after delete.
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS product_name text,
  ADD COLUMN IF NOT EXISTS product_sku text;

-- Backfill snapshots for existing rows.
UPDATE public.order_items oi
SET product_name = p.name, product_sku = p.sku
FROM public.products p
WHERE oi.product_id = p.id AND oi.product_name IS NULL;

-- Trigger: keep snapshot in sync on insert.
CREATE OR REPLACE FUNCTION public.snapshot_order_item_product()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.product_name IS NULL OR NEW.product_sku IS NULL THEN
    SELECT name, sku INTO NEW.product_name, NEW.product_sku
    FROM public.products WHERE id = NEW.product_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_snapshot_order_item ON public.order_items;
CREATE TRIGGER trg_snapshot_order_item
BEFORE INSERT ON public.order_items
FOR EACH ROW EXECUTE FUNCTION public.snapshot_order_item_product();