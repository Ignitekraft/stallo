CREATE OR REPLACE FUNCTION public.guard_order_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_items_subtotal numeric;
  v_invoice public.service_invoices%ROWTYPE;
BEGIN
  IF NEW.status NOT IN ('PAID', 'DEBT') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
    AND OLD.status IS NOT DISTINCT FROM NEW.status
    AND ROW(
      OLD.organization_id, OLD.subtotal, OLD.tax, OLD.discount,
      OLD.total_amount, OLD.sales_channel, OLD.reference_id, OLD.payment_method
    ) IS NOT DISTINCT FROM ROW(
      NEW.organization_id, NEW.subtotal, NEW.tax, NEW.discount,
      NEW.total_amount, NEW.sales_channel, NEW.reference_id, NEW.payment_method
    ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF current_setting('dashpos.verified_order_status', true) IS DISTINCT FROM NEW.id::text
      AND current_setting('tapkobo.verified_order_status', true) IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'Orders must use a verified checkout flow before payment status can be set';
    END IF;
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    IF current_setting('dashpos.verified_order_status', true) IS DISTINCT FROM NEW.id::text
      AND current_setting('tapkobo.verified_order_status', true) IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'Orders must use a verified checkout flow before payment status can be set';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'Cannot complete an order without items';
  END IF;

  IF NEW.sales_channel = 'SERVICE' THEN
    SELECT * INTO v_invoice
    FROM public.service_invoices
    WHERE id::text = NEW.reference_id
      AND organization_id = NEW.organization_id
      AND customer_id IS NOT DISTINCT FROM NEW.customer_id
      AND status <> 'cancelled';

    IF NOT FOUND OR ROUND(v_invoice.total_amount, 2) IS DISTINCT FROM ROUND(NEW.total_amount, 2) THEN
      RAISE EXCEPTION 'Service orders must match an active invoice and its customer';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.order_items oi
      WHERE oi.order_id = NEW.id
        AND (
          oi.organization_id IS DISTINCT FROM NEW.organization_id
          OR oi.product_id IS NOT NULL
          OR oi.quantity <= 0
          OR NULLIF(BTRIM(oi.product_name), '') IS NULL
          OR ROUND(oi.subtotal, 2) IS DISTINCT FROM ROUND(oi.quantity * oi.unit_price, 2)
        )
    ) THEN
      RAISE EXCEPTION 'Service order items must have valid service snapshots and totals';
    END IF;
  ELSIF EXISTS (
    SELECT 1
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = NEW.id
      AND (
        oi.organization_id IS DISTINCT FROM NEW.organization_id
        OR p.organization_id IS DISTINCT FROM NEW.organization_id
        OR oi.quantity <= 0
        OR oi.unit_price IS DISTINCT FROM p.base_price
        OR ROUND(oi.subtotal, 2) IS DISTINCT FROM ROUND(oi.quantity * oi.unit_price, 2)
      )
  ) THEN
    RAISE EXCEPTION 'Order items must have valid quantities, prices, and organization ownership';
  END IF;

  SELECT COALESCE(SUM(ROUND(oi.quantity * oi.unit_price, 2)), 0)
  INTO v_items_subtotal
  FROM public.order_items oi
  WHERE oi.order_id = NEW.id;

  IF ROUND(COALESCE(NEW.subtotal, 0), 2) IS DISTINCT FROM ROUND(v_items_subtotal, 2)
    OR ROUND(COALESCE(NEW.total_amount, 0), 2) IS DISTINCT FROM GREATEST(
      0,
      ROUND(COALESCE(NEW.subtotal, 0) + COALESCE(NEW.tax, 0) - COALESCE(NEW.discount, 0), 2)
    ) THEN
    RAISE EXCEPTION 'Order totals do not match the order items';
  END IF;

  RETURN NEW;
END;
$$;
