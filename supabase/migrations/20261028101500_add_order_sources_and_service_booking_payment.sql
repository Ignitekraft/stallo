ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS source_channel text NOT NULL DEFAULT 'POS';

UPDATE public.orders
SET source_channel = CASE sales_channel
  WHEN 'ONLINE' THEN 'ONLINE'
  WHEN 'SERVICE' THEN 'PHYSICAL_OFFICE'
  ELSE 'POS'
END;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS source_channel text NOT NULL DEFAULT 'PHYSICAL_OFFICE',
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.service_invoices
  ADD COLUMN IF NOT EXISTS source_channel text NOT NULL DEFAULT 'PHYSICAL_OFFICE',
  ADD COLUMN IF NOT EXISTS expected_payment_method text,
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

UPDATE public.service_invoices invoice
SET source_channel = COALESCE(order_row.source_channel, 'PHYSICAL_OFFICE'),
    created_by = COALESCE(invoice.created_by, order_row.created_by)
FROM public.orders order_row
WHERE order_row.reference_id = invoice.id::text
  AND order_row.sales_channel = 'SERVICE'
  AND order_row.organization_id = invoice.organization_id;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_source_channel_check
  CHECK (source_channel IN (
    'POS', 'ONLINE', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK',
    'PHYSICAL_OFFICE', 'ONLINE_BOOKING'
  ));

CREATE OR REPLACE FUNCTION public.set_order_source_channel()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.sales_channel = 'ONLINE' AND NEW.source_channel = 'POS' THEN
    NEW.source_channel := 'ONLINE';
  ELSIF NEW.sales_channel = 'SERVICE' AND NEW.source_channel = 'POS' THEN
    NEW.source_channel := 'PHYSICAL_OFFICE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_source_channel ON public.orders;
CREATE TRIGGER trg_orders_source_channel
BEFORE INSERT OR UPDATE OF sales_channel, source_channel ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.set_order_source_channel();

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_source_channel_check
  CHECK (source_channel IN (
    'PHYSICAL_OFFICE', 'ONLINE_BOOKING', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK'
  ));

ALTER TABLE public.service_invoices
  ADD CONSTRAINT service_invoices_source_channel_check
  CHECK (source_channel IN (
    'PHYSICAL_OFFICE', 'ONLINE_BOOKING', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK'
  )),
  ADD CONSTRAINT service_invoices_expected_payment_method_check
  CHECK (expected_payment_method IS NULL OR expected_payment_method IN (
    'CASH', 'CARD', 'TRANSFER', 'NQR', 'CREDIT'
  ));

CREATE OR REPLACE FUNCTION public.sync_offline_cash_sale(
  _order_id uuid,
  _organization_id uuid,
  _branch_name text,
  _created_at timestamptz,
  _customer_id uuid,
  _subtotal numeric,
  _tax numeric,
  _discount numeric,
  _total numeric,
  _items jsonb,
  _source_channel text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order_id uuid;
BEGIN
  IF _source_channel IS NULL OR _source_channel NOT IN ('POS', 'ONLINE', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK') THEN
    RAISE EXCEPTION 'Invalid commerce sale source';
  END IF;

  v_order_id := public.sync_offline_cash_sale(
    _order_id, _organization_id, _branch_name, _created_at, _customer_id,
    _subtotal, _tax, _discount, _total, _items
  );

  UPDATE public.orders
  SET source_channel = _source_channel
  WHERE id = v_order_id
    AND organization_id = _organization_id
    AND sales_channel = 'POS';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offline sale source could not be saved';
  END IF;
  RETURN v_order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_cash_sale(
  uuid, uuid, text, timestamptz, uuid, numeric, numeric, numeric, numeric, jsonb, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_cash_sale(
  uuid, uuid, text, timestamptz, uuid, numeric, numeric, numeric, numeric, jsonb, text
) TO authenticated;

CREATE OR REPLACE FUNCTION public.sync_offline_service_booking(
  _booking_id uuid,
  _invoice_id uuid,
  _job_id uuid,
  _organization_id uuid,
  _service_id uuid,
  _customer_name text,
  _customer_email text,
  _scheduled_at timestamptz,
  _created_at timestamptz,
  _expected_service_name text,
  _expected_service_price numeric,
  _expected_duration_minutes integer,
  _source_channel text,
  _expected_payment_method text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF _source_channel IS NULL OR _source_channel NOT IN (
    'PHYSICAL_OFFICE', 'ONLINE_BOOKING', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK'
  ) THEN
    RAISE EXCEPTION 'Invalid service booking source';
  END IF;
  IF _expected_payment_method IS NULL OR _expected_payment_method NOT IN ('CASH', 'CARD', 'TRANSFER', 'NQR', 'CREDIT') THEN
    RAISE EXCEPTION 'Invalid expected service payment method';
  END IF;

  v_result := public.sync_offline_service_booking(
    _booking_id, _invoice_id, _job_id, _organization_id, _service_id,
    _customer_name, _customer_email, _scheduled_at, _created_at,
    _expected_service_name, _expected_service_price, _expected_duration_minutes
  );

  UPDATE public.bookings
  SET source_channel = _source_channel,
      created_by = COALESCE(created_by, auth.uid())
  WHERE id = _booking_id
    AND organization_id = _organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking source could not be saved';
  END IF;

  UPDATE public.service_invoices
  SET source_channel = _source_channel,
      expected_payment_method = _expected_payment_method,
      created_by = COALESCE(created_by, auth.uid())
  WHERE id = _invoice_id
    AND organization_id = _organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service invoice source and expected payment method could not be saved';
  END IF;

  UPDATE public.orders
  SET source_channel = _source_channel,
      created_by = COALESCE(created_by, auth.uid())
  WHERE reference_id = _invoice_id::text
    AND organization_id = _organization_id
    AND sales_channel = 'SERVICE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service order attribution could not be saved';
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_service_booking(
  uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, numeric, integer, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_service_booking(
  uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, numeric, integer, text, text
) TO authenticated;
