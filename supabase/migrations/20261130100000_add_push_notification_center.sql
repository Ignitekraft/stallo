CREATE TABLE public.push_device_tokens (
  expo_push_token text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('ios', 'android')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_device_tokens_user_id_idx
  ON public.push_device_tokens (user_id);

ALTER TABLE public.push_device_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_device_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.push_device_tokens TO service_role;

CREATE OR REPLACE FUNCTION public.register_push_device_token(
  _expo_push_token text,
  _platform text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL
     OR _platform IS NULL
     OR _platform NOT IN ('ios', 'android')
     OR _expo_push_token IS NULL
     OR length(_expo_push_token) > 500
     OR _expo_push_token !~ '^(Expo|Exponent)PushToken\[[^]]+\]$' THEN
    RAISE EXCEPTION 'Invalid push notification registration';
  END IF;

  INSERT INTO public.push_device_tokens (expo_push_token, user_id, platform)
  VALUES (_expo_push_token, v_user_id, _platform)
  ON CONFLICT (expo_push_token) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        platform = EXCLUDED.platform,
        updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.unregister_push_device_token(
  _expo_push_token text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication is required';
  END IF;

  DELETE FROM public.push_device_tokens
  WHERE expo_push_token = _expo_push_token
    AND user_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.register_push_device_token(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unregister_push_device_token(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_device_token(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_push_device_token(text) TO authenticated;

-- User-specific notifications may have no organization. Do not assign those
-- rows to the first organization through the legacy default-org trigger.
DROP TRIGGER IF EXISTS set_org_id_trg ON public.notifications;

UPDATE public.notifications AS notification
SET organization_id = orders.organization_id
FROM public.orders AS orders
WHERE notification.order_id = orders.id
  AND notification.organization_id IS DISTINCT FROM orders.organization_id;

DROP POLICY IF EXISTS "auth read own notifications" ON public.notifications;
DROP POLICY IF EXISTS "auth write notifications" ON public.notifications;
DROP POLICY IF EXISTS "auth update own notifications" ON public.notifications;
DROP POLICY IF EXISTS "org read own notifications" ON public.notifications;
DROP POLICY IF EXISTS "self insert notifications" ON public.notifications;
DROP POLICY IF EXISTS "org update own notifications" ON public.notifications;
DROP POLICY IF EXISTS "notification center read" ON public.notifications;
DROP POLICY IF EXISTS "notification center insert" ON public.notifications;
DROP POLICY IF EXISTS "notification center update" ON public.notifications;
DROP POLICY IF EXISTS "notification center delete" ON public.notifications;

CREATE POLICY "notification center read"
  ON public.notifications FOR SELECT TO authenticated
  USING (
    (organization_id IS NULL AND user_id = auth.uid())
    OR (
      organization_id IS NOT NULL
      AND public.is_org_member(auth.uid(), organization_id)
      AND (user_id IS NULL OR user_id = auth.uid())
    )
  );

CREATE POLICY "notification center insert"
  ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (
      organization_id IS NULL
      OR public.is_org_member(auth.uid(), organization_id)
    )
  );

CREATE POLICY "notification center update"
  ON public.notifications FOR UPDATE TO authenticated
  USING (
    (organization_id IS NULL AND user_id = auth.uid())
    OR (
      organization_id IS NOT NULL
      AND public.is_org_member(auth.uid(), organization_id)
      AND (user_id IS NULL OR user_id = auth.uid())
    )
  )
  WITH CHECK (
    (organization_id IS NULL AND user_id = auth.uid())
    OR (
      organization_id IS NOT NULL
      AND public.is_org_member(auth.uid(), organization_id)
      AND (user_id IS NULL OR user_id = auth.uid())
    )
  );

CREATE POLICY "notification center delete"
  ON public.notifications FOR DELETE TO authenticated
  USING (
    (organization_id IS NULL AND user_id = auth.uid())
    OR (
      organization_id IS NOT NULL
      AND public.is_org_member(auth.uid(), organization_id)
      AND (user_id IS NULL OR user_id = auth.uid())
    )
  );

REVOKE UPDATE ON public.notifications FROM authenticated;
GRANT UPDATE (read) ON public.notifications TO authenticated;
GRANT DELETE ON public.notifications TO authenticated;

CREATE OR REPLACE FUNCTION public.dispatch_notification_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_token text;
BEGIN
  FOR v_token IN
    SELECT DISTINCT device.expo_push_token
    FROM public.push_device_tokens AS device
    WHERE device.user_id = NEW.user_id
       OR (
         NEW.user_id IS NULL
         AND NEW.organization_id IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM public.organization_members AS member
           WHERE member.organization_id = NEW.organization_id
             AND member.user_id = device.user_id
         )
       )
  LOOP
    PERFORM net.http_post(
      url := 'https://exp.host/--/api/v2/push/send',
      body := jsonb_build_object(
        'to', v_token,
        'title', 'TapKobo',
        'body', 'You have a new notification. Tap to view it.',
        'sound', 'default',
        'data', jsonb_build_object('notificationId', NEW.id, 'url', '/notifications')
      ),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 10000
    );
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS dispatch_notification_push_trg ON public.notifications;
CREATE TRIGGER dispatch_notification_push_trg
AFTER INSERT ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.dispatch_notification_push();

CREATE OR REPLACE FUNCTION public.create_organization_notification(
  _organization_id uuid,
  _title text,
  _body text,
  _type text,
  _order_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  IF _organization_id IS NULL THEN
    RAISE EXCEPTION 'Organization is required for business notifications';
  END IF;

  FOR v_user_id IN
    SELECT DISTINCT member.user_id
    FROM public.organization_members AS member
    WHERE member.organization_id = _organization_id
  LOOP
    INSERT INTO public.notifications (organization_id, user_id, title, body, type, order_id)
    VALUES (_organization_id, v_user_id, _title, _body, _type, _order_id);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.create_organization_notification(uuid, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated;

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
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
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

    PERFORM public.create_organization_notification(
      NEW.organization_id,
      v_title,
      v_body,
      NEW.status::text,
      NEW.id
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_booking_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_service_name text;
  v_title text;
  v_body text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  SELECT service.name
    INTO v_service_name
    FROM public.services AS service
   WHERE service.id = NEW.service_id;

  IF TG_OP = 'INSERT' THEN
    v_title := 'New booking request';
    v_body := COALESCE(v_service_name, 'A service') || ' appointment requested.';
  ELSE
    v_title := 'Booking updated';
    v_body := COALESCE(v_service_name, 'A service') || ' booking is now ' || NEW.status || '.';
  END IF;

  PERFORM public.create_organization_notification(
    NEW.organization_id,
    v_title,
    v_body,
    'BOOKING'
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_booking_activity_trg ON public.bookings;
CREATE TRIGGER notify_booking_activity_trg
AFTER INSERT OR UPDATE OF status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.notify_booking_activity();

CREATE OR REPLACE FUNCTION public.notify_inventory_low_stock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product_name text;
BEGIN
  IF NEW.reorder_point <= 0 OR NEW.current_stock > NEW.reorder_point THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.current_stock <= OLD.reorder_point
     AND NEW.reorder_point <= OLD.current_stock THEN
    RETURN NEW;
  END IF;

  SELECT product.name
    INTO v_product_name
    FROM public.products AS product
   WHERE product.id = NEW.product_id;

  PERFORM public.create_organization_notification(
    NEW.organization_id,
    'Low stock alert',
    COALESCE(v_product_name, 'An item') || ' is at or below its reorder level at ' || NEW.branch_name || '.',
    'LOW_STOCK'
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_inventory_low_stock_trg ON public.inventory;
CREATE TRIGGER notify_inventory_low_stock_trg
AFTER INSERT OR UPDATE OF current_stock, reorder_point ON public.inventory
FOR EACH ROW EXECUTE FUNCTION public.notify_inventory_low_stock();

CREATE OR REPLACE FUNCTION public.notify_wallet_transaction_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text;
  v_body text;
BEGIN
  IF NEW.entry_type = 'REVERSAL' THEN
    RETURN NEW;
  END IF;

  IF NEW.status NOT IN ('SUCCEEDED', 'FAILED') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  v_title := CASE NEW.status
    WHEN 'SUCCEEDED' THEN 'Wallet activity completed'
    ELSE 'Wallet activity failed'
  END;
  v_body := CASE NEW.status
    WHEN 'SUCCEEDED' THEN 'A wallet transaction was completed.'
    ELSE 'A wallet transaction could not be completed.'
  END;

  PERFORM public.create_organization_notification(
    NEW.organization_id,
    v_title,
    v_body,
    'WALLET'
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_wallet_transaction_status_trg ON public.wallet_transactions;
CREATE TRIGGER notify_wallet_transaction_status_trg
AFTER INSERT OR UPDATE OF status ON public.wallet_transactions
FOR EACH ROW EXECUTE FUNCTION public.notify_wallet_transaction_status();

CREATE OR REPLACE FUNCTION public.notify_account_security_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account password changed', 'Your TapKobo account password was changed.', 'ACCOUNT');
  ELSIF NEW.email IS DISTINCT FROM OLD.email THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account email changed', 'The email on your TapKobo account was changed.', 'ACCOUNT');
  ELSIF NEW.phone IS DISTINCT FROM OLD.phone THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account phone changed', 'The phone number on your TapKobo account was changed.', 'ACCOUNT');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_account_security_change_trg ON auth.users;
CREATE TRIGGER notify_account_security_change_trg
AFTER UPDATE ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.notify_account_security_change();
