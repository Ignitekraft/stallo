ALTER FUNCTION public.checkout_order(uuid, text) RENAME TO checkout_order_internal;
REVOKE EXECUTE ON FUNCTION public.checkout_order_internal(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.create_debt_for_order(uuid, date, text) RENAME TO create_debt_for_order_internal;
REVOKE EXECUTE ON FUNCTION public.create_debt_for_order_internal(uuid, date, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_order_payment_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_items_subtotal numeric;
BEGIN
  IF NEW.status NOT IN ('PAID', 'DEBT') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF current_setting('tapkobo.verified_order_status', true) IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'Orders must use a verified checkout flow before payment status can be set';
    END IF;
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    IF current_setting('tapkobo.verified_order_status', true) IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'Orders must use a verified checkout flow before payment status can be set';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.order_items
    WHERE order_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Cannot complete an order without items';
  END IF;

  IF EXISTS (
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
    OR ROUND(COALESCE(NEW.total_amount, 0), 2) IS DISTINCT FROM
      GREATEST(0, ROUND(
        COALESCE(NEW.subtotal, 0) + COALESCE(NEW.tax, 0) - COALESCE(NEW.discount, 0),
        2
      )) THEN
    RAISE EXCEPTION 'Order totals do not match the order items';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_order_payment_status ON public.orders;
CREATE TRIGGER guard_order_payment_status
BEFORE INSERT OR UPDATE ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.guard_order_payment_status();

CREATE OR REPLACE FUNCTION public.checkout_order(
  _order_id uuid,
  _payment_method text DEFAULT 'CASH'
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
BEGIN
  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_order
  FROM public.checkout_order_internal(_order_id, _payment_method);
  RETURN v_order;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_debt_for_order(
  _order_id uuid,
  _due_date date DEFAULT NULL,
  _notes text DEFAULT NULL
)
RETURNS public.customer_debts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debt public.customer_debts;
BEGIN
  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_debt
  FROM public.create_debt_for_order_internal(_order_id, _due_date, _notes);
  RETURN v_debt;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.checkout_order(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_order(uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
