UPDATE public.notifications AS notification
SET organization_id = orders.organization_id
FROM public.orders AS orders
WHERE notification.order_id = orders.id
  AND notification.type IN ('PAID', 'CANCELLED')
  AND notification.organization_id IS DISTINCT FROM orders.organization_id;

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
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    v_title := CASE NEW.status
      WHEN 'PAID' THEN 'Order Paid'
      WHEN 'PROCESSING' THEN 'Order Processing'
      WHEN 'SHIPPED' THEN 'Order Shipped'
      WHEN 'DELIVERED' THEN 'Order Delivered'
      WHEN 'PENDING' THEN 'Order Pending'
      WHEN 'CANCELLED' THEN 'Order Cancelled'
      ELSE 'Order Update'
    END;
    v_body := 'Order ' || substr(NEW.id::text, 1, 8) || ' is now ' || NEW.status;

    INSERT INTO public.notifications (organization_id, user_id, title, body, type, order_id)
    VALUES (NEW.organization_id, NEW.created_by, v_title, v_body, NEW.status::text, NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
