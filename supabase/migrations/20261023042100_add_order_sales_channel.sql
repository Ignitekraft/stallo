ALTER TABLE public.orders
  ADD COLUMN sales_channel text NOT NULL DEFAULT 'UNKNOWN'
  CHECK (sales_channel IN ('POS', 'ONLINE', 'SERVICE', 'UNKNOWN'));

CREATE OR REPLACE FUNCTION public.set_order_sales_channel()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.sales_channel = 'UNKNOWN' THEN
    IF upper(coalesce(NEW.payment_method, '')) = 'SERVICE' THEN
      NEW.sales_channel := 'SERVICE';
    ELSIF upper(coalesce(NEW.payment_method, '')) IN ('ECOMMERCE', 'WEBHOOK')
      OR NEW.reference_id IS NOT NULL THEN
      NEW.sales_channel := 'ONLINE';
    ELSIF NEW.created_by IS NOT NULL
      OR upper(coalesce(NEW.payment_method, '')) IN ('CASH', 'CREDIT') THEN
      NEW.sales_channel := 'POS';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_orders_sales_channel
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_order_sales_channel();
