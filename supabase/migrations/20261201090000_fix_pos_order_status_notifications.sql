CREATE OR REPLACE FUNCTION public.notify_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text;
  v_body text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'PENDING'
       AND (NEW.is_parked OR NEW.sales_channel = 'POS') THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  ELSIF NEW.status <> 'PENDING' THEN
    DELETE FROM public.notifications
     WHERE order_id = NEW.id
       AND type = 'PENDING';
  END IF;

  v_title := CASE NEW.status
    WHEN 'PAID' THEN 'Order Paid'
    WHEN 'PROCESSING' THEN 'Order Processing'
    WHEN 'SHIPPED' THEN 'Order Shipped'
    WHEN 'DELIVERED' THEN 'Order Delivered'
    WHEN 'PENDING' THEN 'Order Pending'
    WHEN 'CANCELLED' THEN 'Order Cancelled'
    WHEN 'DEBT' THEN 'Order on Account'
    ELSE 'Order Update'
  END;
  v_body := 'Order ' || substr(NEW.id::text, 1, 8) || ' is now ' || NEW.status;

  PERFORM public.create_organization_notification(
    NEW.organization_id,
    v_title,
    v_body,
    NEW.status::text,
    NEW.id
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_pos_order_pending_failure_notification(_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  SELECT orders.*
    INTO v_order
    FROM public.orders AS orders
   WHERE orders.id = _order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_order.status <> 'PENDING'
     OR v_order.is_parked
     OR v_order.sales_channel IS DISTINCT FROM 'POS' THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.notifications AS notification
     WHERE notification.order_id = v_order.id
       AND notification.organization_id = v_order.organization_id
       AND notification.type = 'PENDING'
  ) THEN
    RETURN;
  END IF;

  PERFORM public.create_organization_notification(
    v_order.organization_id,
    'Sale Pending',
    'Checkout could not be completed for order '
      || substr(v_order.id::text, 1, 8)
      || '. Review it in Orders.',
    'PENDING',
    v_order.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_pos_order_pending_failure_notification(uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_pos_order_pending_failure(_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_organization_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  SELECT orders.organization_id
    INTO v_organization_id
    FROM public.orders AS orders
   WHERE orders.id = _order_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT public.is_org_member(v_user_id, v_organization_id) THEN
    RAISE EXCEPTION 'Not authorized to notify this order';
  END IF;

  PERFORM public.create_pos_order_pending_failure_notification(_order_id);
END;
$$;

REVOKE ALL ON FUNCTION public.notify_pos_order_pending_failure(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_pos_order_pending_failure(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_pos_order_payment_failure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('FAILED', 'EXPIRED')
     AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM public.create_pos_order_pending_failure_notification(NEW.order_id);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_pos_order_payment_failure()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS notify_pos_order_payment_failure_trg
  ON public.payment_intents;
CREATE TRIGGER notify_pos_order_payment_failure_trg
AFTER INSERT OR UPDATE OF status ON public.payment_intents
FOR EACH ROW EXECUTE FUNCTION public.notify_pos_order_payment_failure();

DELETE FROM public.notifications AS notification
USING public.orders AS orders
WHERE notification.order_id = orders.id
  AND notification.type = 'PENDING'
  AND orders.status <> 'PENDING';
