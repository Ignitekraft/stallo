CREATE TABLE public.storefront_booking_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storefront_id uuid NOT NULL REFERENCES public.storefronts(id) ON DELETE CASCADE,
  booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (storefront_id, idempotency_key)
);

ALTER TABLE public.storefront_booking_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storefront_booking_details FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.storefront_booking_details TO service_role;

CREATE OR REPLACE FUNCTION public.create_storefront_service_booking(
  _store_slug text,
  _service_id uuid,
  _customer_name text,
  _customer_email text,
  _customer_phone text,
  _scheduled_at timestamptz,
  _customer_note text,
  _idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_store public.storefronts%ROWTYPE;
  v_service public.services%ROWTYPE;
  v_existing public.storefront_booking_details%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
  v_booking_id uuid := gen_random_uuid();
  v_invoice_id uuid := gen_random_uuid();
  v_job_id uuid := gen_random_uuid();
  v_customer_id uuid;
  v_reference text;
  v_note text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Storefront booking requests are not authorized' USING ERRCODE = '42501';
  END IF;

  IF _store_slug IS NULL OR _store_slug !~ '^[a-z0-9][a-z0-9-]{0,59}$'
    OR _customer_name IS NULL OR length(btrim(_customer_name)) NOT BETWEEN 1 AND 120
    OR _customer_email IS NULL OR length(btrim(_customer_email)) > 254
    OR _customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR (_customer_phone IS NOT NULL AND length(btrim(_customer_phone)) > 40)
    OR (_customer_note IS NOT NULL AND length(btrim(_customer_note)) > 500)
    OR _scheduled_at IS NULL OR _scheduled_at <= now()
    OR _idempotency_key IS NULL OR _idempotency_key !~ '^[A-Za-z0-9_-]{16,100}$' THEN
    RAISE EXCEPTION 'Invalid storefront booking request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_store
  FROM public.storefronts
  WHERE slug = _store_slug AND is_published = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Storefront not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_store.id::text || ':' || _idempotency_key, 0));
  SELECT * INTO v_existing
  FROM public.storefront_booking_details
  WHERE storefront_id = v_store.id AND idempotency_key = _idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = v_existing.booking_id;
    RETURN jsonb_build_object(
      'booking_id', v_booking.id,
      'reference_id', 'BK-' || upper(substr(v_booking.id::text, 1, 8)),
      'scheduled_at', v_booking.scheduled_at,
      'existing', true
    );
  END IF;

  SELECT * INTO v_service
  FROM public.services
  WHERE id = _service_id
    AND organization_id = v_store.organization_id
    AND active = true
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This service is no longer available' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    v_store.organization_id::text || ':' || lower(btrim(_customer_email)),
    0
  ));
  SELECT id INTO v_customer_id
  FROM public.customers
  WHERE organization_id = v_store.organization_id
    AND lower(email) = lower(btrim(_customer_email))
  ORDER BY created_at, id
  LIMIT 1
  FOR UPDATE;

  IF v_customer_id IS NULL THEN
    INSERT INTO public.customers (organization_id, name, email, phone)
    VALUES (
      v_store.organization_id,
      btrim(_customer_name),
      lower(btrim(_customer_email)),
      NULLIF(btrim(_customer_phone), '')
    )
    RETURNING id INTO v_customer_id;
  ELSE
    UPDATE public.customers
    SET name = btrim(_customer_name),
        phone = COALESCE(NULLIF(btrim(_customer_phone), ''), phone),
        updated_at = now()
    WHERE id = v_customer_id;
  END IF;

  v_note := NULLIF(btrim(_customer_note), '');

  INSERT INTO public.bookings (
    id, organization_id, customer_id, customer_name, customer_phone, customer_email,
    service_id, scheduled_at, duration_minutes, status, notes, source_channel
  ) VALUES (
    v_booking_id, v_store.organization_id, v_customer_id, btrim(_customer_name),
    NULLIF(btrim(_customer_phone), ''), lower(btrim(_customer_email)),
    v_service.id, _scheduled_at, v_service.duration_minutes, 'booked', v_note, 'ONLINE_BOOKING'
  );

  INSERT INTO public.service_invoices (
    id, organization_id, customer_id, customer_name, customer_email, status,
    total_amount, due_at, source_channel, expected_payment_method
  ) VALUES (
    v_invoice_id, v_store.organization_id, v_customer_id, btrim(_customer_name),
    lower(btrim(_customer_email)), 'pending', v_service.price,
    now() + interval '7 days', 'ONLINE_BOOKING', NULL
  );

  INSERT INTO public.service_invoice_items (invoice_id, description, quantity, unit_price, amount)
  VALUES (v_invoice_id, v_service.name, 1, v_service.price, v_service.price);

  INSERT INTO public.jobs (
    id, organization_id, booking_id, service_id, customer_name, status, notes
  ) VALUES (
    v_job_id, v_store.organization_id, v_booking_id, v_service.id,
    btrim(_customer_name), 'booked',
    concat_ws(E'\n', 'Online booking request', v_note)
  );

  PERFORM public.ensure_service_invoice_financial_records(v_invoice_id);
  UPDATE public.orders
  SET source_channel = 'ONLINE_BOOKING'
  WHERE reference_id = v_invoice_id::text
    AND organization_id = v_store.organization_id
    AND sales_channel = 'SERVICE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service booking order attribution could not be saved';
  END IF;

  INSERT INTO public.storefront_booking_details (storefront_id, booking_id, idempotency_key)
  VALUES (v_store.id, v_booking_id, _idempotency_key);

  v_reference := 'BK-' || upper(substr(v_booking_id::text, 1, 8));
  RETURN jsonb_build_object(
    'booking_id', v_booking_id,
    'reference_id', v_reference,
    'scheduled_at', _scheduled_at,
    'existing', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_storefront_service_booking(
  text, uuid, text, text, text, timestamptz, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_storefront_service_booking(
  text, uuid, text, text, text, timestamptz, text, text
) TO service_role;
