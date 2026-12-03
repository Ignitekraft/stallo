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
  _expected_duration_minutes integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  service_record public.services%ROWTYPE;
  existing_booking public.bookings%ROWTYPE;
  existing_invoice public.service_invoices%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_org_role(
    auth.uid(),
    _organization_id,
    ARRAY['owner', 'manager']::public.app_role[]
  ) THEN
    RAISE EXCEPTION 'You no longer have permission to create bookings for this organization.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO existing_booking
  FROM public.bookings
  WHERE id = _booking_id;

  IF FOUND THEN
    IF existing_booking.organization_id <> _organization_id
      OR existing_booking.service_id <> _service_id
      OR existing_booking.customer_name <> btrim(_customer_name)
      OR existing_booking.customer_email IS DISTINCT FROM NULLIF(btrim(_customer_email), '')
      OR existing_booking.scheduled_at <> _scheduled_at
      OR NOT EXISTS (
        SELECT 1 FROM public.service_invoices
        WHERE id = _invoice_id AND organization_id = _organization_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM public.jobs
        WHERE id = _job_id AND organization_id = _organization_id AND booking_id = _booking_id
      ) THEN
      RAISE EXCEPTION 'The offline booking reference already exists with different details and needs review.'
        USING ERRCODE = '23505';
    END IF;

    SELECT * INTO existing_invoice
    FROM public.service_invoices
    WHERE id = _invoice_id AND organization_id = _organization_id;

    RETURN jsonb_build_object(
      'booking_id', _booking_id,
      'invoice_id', _invoice_id,
      'job_id', _job_id,
      'invoice_total', existing_invoice.total_amount,
      'created', false
    );
  END IF;

  SELECT * INTO service_record
  FROM public.services
  WHERE id = _service_id
    AND organization_id = _organization_id
    AND active = true
  FOR SHARE;

  IF NOT FOUND
    OR service_record.name IS DISTINCT FROM _expected_service_name
    OR service_record.price IS DISTINCT FROM _expected_service_price
    OR service_record.duration_minutes IS DISTINCT FROM _expected_duration_minutes THEN
    RAISE EXCEPTION 'The selected service changed or is no longer active. The saved booking was kept for review.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.bookings (
    id, organization_id, customer_name, customer_email, service_id,
    scheduled_at, duration_minutes, staff_name, status, created_at
  ) VALUES (
    _booking_id, _organization_id, btrim(_customer_name),
    NULLIF(btrim(_customer_email), ''), _service_id,
    _scheduled_at, service_record.duration_minutes,
    NULL, 'booked', _created_at
  );

  INSERT INTO public.service_invoices (
    id, organization_id, customer_name, customer_email, status,
    total_amount, due_at, created_at
  ) VALUES (
    _invoice_id, _organization_id, btrim(_customer_name),
    NULLIF(btrim(_customer_email), ''), 'pending',
    service_record.price, _created_at + interval '7 days', _created_at
  );

  INSERT INTO public.service_invoice_items (
    invoice_id, description, quantity, unit_price, amount
  ) VALUES (
    _invoice_id, service_record.name, 1,
    service_record.price, service_record.price
  );

  INSERT INTO public.jobs (
    id, organization_id, booking_id, service_id,
    customer_name, assigned_staff, status, notes, created_at
  ) VALUES (
    _job_id, _organization_id, _booking_id, _service_id,
    btrim(_customer_name), NULL, 'booked',
    'Created from booking', _created_at
  );

  RETURN jsonb_build_object(
    'booking_id', _booking_id,
    'invoice_id', _invoice_id,
    'job_id', _job_id,
    'invoice_total', service_record.price,
    'created', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_service_booking(
  uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, numeric, integer
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_service_booking(
  uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, timestamptz, text, numeric, integer
) TO authenticated;
