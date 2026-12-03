ALTER TABLE public.storefronts
  ALTER COLUMN checkout_modes SET DEFAULT ARRAY['ORDER_REQUEST', 'CONTACT']::text[];

ALTER TABLE public.storefronts
  DROP CONSTRAINT storefront_checkout_modes_check;

UPDATE public.storefronts
SET checkout_modes = CASE
  WHEN cardinality(array_remove(checkout_modes, 'CARD')) > 0
    THEN array_remove(checkout_modes, 'CARD')
  ELSE ARRAY['ORDER_REQUEST']::text[]
END
WHERE 'CARD' = ANY(checkout_modes);

ALTER TABLE public.storefronts
  ADD CONSTRAINT storefront_checkout_modes_check
  CHECK (checkout_modes <@ ARRAY['ORDER_REQUEST', 'CONTACT']::text[]);

ALTER TABLE public.storefront_order_details
  ADD CONSTRAINT storefront_order_details_no_card_checkout
  CHECK (checkout_mode = 'ORDER_REQUEST') NOT VALID;

CREATE OR REPLACE FUNCTION public.confirm_manual_pos_payment(_order_id uuid)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_order public.orders;
  v_completed public.orders;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;

  IF NOT FOUND
    OR (
      v_order.sales_channel IS DISTINCT FROM 'POS'
      AND v_order.source_channel IS DISTINCT FROM 'POS'
    )
    OR v_order.payment_method IS NULL
    OR v_order.payment_method NOT IN ('POS', 'CARD') THEN
    RAISE EXCEPTION 'TERMINAL_ORDER_NOT_FOUND';
  END IF;

  IF NOT public.has_org_permission(auth.uid(), v_order.organization_id, 'pos', 'approve') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF v_order.status = 'PAID'
    AND EXISTS (
      SELECT 1
      FROM public.manual_pos_payment_confirmations
      WHERE order_id = _order_id
        AND organization_id = v_order.organization_id
    ) THEN
    RETURN v_order;
  END IF;

  IF v_order.status <> 'PENDING' THEN
    RAISE EXCEPTION 'TERMINAL_ORDER_NOT_PENDING';
  END IF;

  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_completed
  FROM public.checkout_order_internal(_order_id, v_order.payment_method);

  INSERT INTO public.manual_pos_payment_confirmations
    (organization_id, order_id, confirmed_by)
  VALUES (v_order.organization_id, _order_id, auth.uid());

  PERFORM public.post_order_financial_ledger_transaction(_order_id);

  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_manual_pos_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_manual_pos_payment(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_label text := CASE
    WHEN NEW.sales_channel = 'POS' OR NEW.source_channel = 'POS' THEN 'Sale'
    ELSE 'Order'
  END;
  v_title text;
  v_body text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'PENDING'
       AND (NEW.is_parked OR NEW.sales_channel = 'POS' OR NEW.source_channel = 'POS') THEN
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
    WHEN 'PAID' THEN v_label || ' Paid'
    WHEN 'PROCESSING' THEN v_label || ' Processing'
    WHEN 'SHIPPED' THEN v_label || ' Shipped'
    WHEN 'DELIVERED' THEN v_label || ' Delivered'
    WHEN 'PENDING' THEN v_label || ' Pending'
    WHEN 'CANCELLED' THEN v_label || ' Cancelled'
    WHEN 'DEBT' THEN v_label || ' on Account'
    ELSE v_label || ' Update'
  END;
  v_body := v_label || ' ' || substr(NEW.id::text, 1, 8) || ' is now ' || NEW.status;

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
     OR (
       v_order.sales_channel IS DISTINCT FROM 'POS'
       AND v_order.source_channel IS DISTINCT FROM 'POS'
     ) THEN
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
    'Checkout could not be completed for sale '
      || substr(v_order.id::text, 1, 8)
      || '. Review it in Sales.',
    'PENDING',
    v_order.id
  );
END;
$$;

UPDATE public.notifications AS notification
SET title = regexp_replace(notification.title, '^Order', 'Sale'),
    body = regexp_replace(notification.body, '\mOrder\M', 'Sale', 'g')
FROM public.orders AS order_row
WHERE notification.order_id = order_row.id
  AND (order_row.sales_channel = 'POS' OR order_row.source_channel = 'POS')
  AND (notification.title LIKE 'Order %' OR notification.body LIKE '%Order%');

NOTIFY pgrst, 'reload schema';
