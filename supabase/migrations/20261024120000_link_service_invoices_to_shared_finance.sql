ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL;

ALTER TABLE public.service_invoices
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS paid_amount numeric(12, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS paid_at timestamptz;

CREATE OR REPLACE FUNCTION public.set_order_paid_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.status = 'PAID' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.paid_at := COALESCE(NEW.paid_at, now());
    ELSIF OLD.status IS DISTINCT FROM 'PAID' THEN
      NEW.paid_at := COALESCE(NEW.paid_at, now());
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_order_paid_at ON public.orders;
CREATE TRIGGER set_order_paid_at
BEFORE INSERT OR UPDATE ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.set_order_paid_at();

CREATE OR REPLACE VIEW public.daily_summary AS
SELECT
  date_trunc('day', COALESCE(o.paid_at, o.created_at))::date AS day,
  o.branch_name,
  COALESCE(o.payment_method, 'UNKNOWN') AS payment_method,
  COUNT(*) AS order_count,
  SUM(o.total_amount) AS total_sales,
  SUM(o.tax) AS total_tax,
  SUM(o.discount) AS total_discount,
  SUM(o.subtotal) AS total_subtotal,
  COALESCE(SUM(items.cogs), 0) AS total_cost,
  SUM(o.subtotal) - COALESCE(SUM(items.cogs), 0) AS gross_profit
FROM public.orders o
LEFT JOIN (
  SELECT oi.order_id, SUM(oi.quantity * COALESCE(p.cost_price, 0)) AS cogs
  FROM public.order_items oi
  JOIN public.products p ON p.id = oi.product_id
  GROUP BY oi.order_id
) items ON items.order_id = o.id
WHERE o.status = 'PAID'
GROUP BY 1, 2, 3;

CREATE INDEX IF NOT EXISTS bookings_customer_id_idx
  ON public.bookings(customer_id);

CREATE INDEX IF NOT EXISTS service_invoices_customer_id_idx
  ON public.service_invoices(customer_id);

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
      OLD.organization_id, OLD.customer_id, OLD.subtotal, OLD.tax, OLD.discount,
      OLD.total_amount, OLD.sales_channel, OLD.reference_id, OLD.payment_method
    ) IS NOT DISTINCT FROM ROW(
      NEW.organization_id, NEW.customer_id, NEW.subtotal, NEW.tax, NEW.discount,
      NEW.total_amount, NEW.sales_channel, NEW.reference_id, NEW.payment_method
    ) THEN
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

  IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE order_id = NEW.id) THEN
    RAISE EXCEPTION 'Cannot complete an order without items';
  END IF;

  IF NEW.sales_channel = 'SERVICE' THEN
    SELECT * INTO v_invoice
    FROM public.service_invoices
    WHERE id::text = NEW.reference_id
      AND organization_id = NEW.organization_id
      AND customer_id = NEW.customer_id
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

UPDATE public.orders
SET paid_at = created_at
WHERE status = 'PAID'
  AND paid_at IS NULL;

CREATE OR REPLACE FUNCTION public.ensure_service_invoice_financial_records(_invoice_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_invoice public.service_invoices%ROWTYPE;
  v_customer_id uuid;
  v_order public.orders%ROWTYPE;
  v_debt public.customer_debts%ROWTYPE;
  v_item record;
  v_item_total numeric;
  v_existing_debt boolean := false;
BEGIN
  SELECT * INTO v_invoice
  FROM public.service_invoices
  WHERE id = _invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Service invoice not found';
  END IF;

  v_customer_id := v_invoice.customer_id;
  IF v_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customers
    WHERE id = v_customer_id AND organization_id = v_invoice.organization_id
  ) THEN
    RAISE EXCEPTION 'Service invoice customer belongs to another organization';
  END IF;

  IF v_customer_id IS NULL THEN
    IF NULLIF(BTRIM(v_invoice.customer_email), '') IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(
        v_invoice.organization_id::text || ':' || LOWER(BTRIM(v_invoice.customer_email)),
        0
      ));
      SELECT id INTO v_customer_id
      FROM public.customers
      WHERE organization_id = v_invoice.organization_id
        AND LOWER(email) = LOWER(BTRIM(v_invoice.customer_email))
      ORDER BY created_at, id
      LIMIT 1;
    END IF;

    IF v_customer_id IS NULL THEN
      INSERT INTO public.customers (organization_id, name, email)
      VALUES (
        v_invoice.organization_id,
        BTRIM(v_invoice.customer_name),
        NULLIF(BTRIM(v_invoice.customer_email), '')
      )
      RETURNING id INTO v_customer_id;
    END IF;

    UPDATE public.service_invoices
    SET customer_id = v_customer_id
    WHERE id = v_invoice.id;
  END IF;

  IF v_invoice.status IN ('draft', 'cancelled') THEN
    RETURN v_customer_id;
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE reference_id = v_invoice.id::text
    AND sales_channel = 'SERVICE'
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.orders (
      organization_id, customer_id, subtotal, tax, discount, total_amount,
      status, payment_method, reference_id, is_parked, branch_name, created_by, sales_channel
    ) VALUES (
      v_invoice.organization_id, v_customer_id, v_invoice.total_amount, 0, 0,
      v_invoice.total_amount, 'PENDING', 'SERVICE', v_invoice.id::text,
      false, 'Service', auth.uid(), 'SERVICE'
    )
    RETURNING * INTO v_order;
  ELSIF v_order.organization_id IS DISTINCT FROM v_invoice.organization_id THEN
    RAISE EXCEPTION 'Service invoice order belongs to another organization';
  ELSE
    UPDATE public.orders
    SET customer_id = v_customer_id
    WHERE id = v_order.id
      AND customer_id IS DISTINCT FROM v_customer_id;
    v_order.customer_id := v_customer_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE order_id = v_order.id) THEN
    SELECT COALESCE(SUM(ROUND(amount, 2)), 0) INTO v_item_total
    FROM public.service_invoice_items
    WHERE invoice_id = v_invoice.id;

    IF v_item_total = ROUND(v_invoice.total_amount, 2) THEN
      FOR v_item IN
        SELECT description, amount
        FROM public.service_invoice_items
        WHERE invoice_id = v_invoice.id
        ORDER BY created_at, id
      LOOP
        INSERT INTO public.order_items (
          order_id, organization_id, product_id, product_name, product_sku,
          quantity, unit_price, subtotal
        ) VALUES (
          v_order.id, v_invoice.organization_id, NULL, v_item.description, 'SERVICE',
          1, v_item.amount, v_item.amount
        );
      END LOOP;
    ELSE
      INSERT INTO public.order_items (
        order_id, organization_id, product_id, product_name, product_sku,
        quantity, unit_price, subtotal
      ) VALUES (
        v_order.id, v_invoice.organization_id, NULL, 'Service invoice', 'SERVICE',
        1, v_invoice.total_amount, v_invoice.total_amount
      );
    END IF;
  END IF;

  IF v_order.status = 'PENDING' THEN
    PERFORM set_config('tapkobo.verified_order_status', v_order.id::text, true);
    UPDATE public.orders
    SET status = 'DEBT',
        payment_method = 'SERVICE',
        is_parked = false
    WHERE id = v_order.id;
  ELSIF v_order.status NOT IN ('DEBT', 'PAID') THEN
    RAISE EXCEPTION 'Service invoice is linked to an order that cannot become a receivable';
  END IF;

  SELECT * INTO v_debt
  FROM public.customer_debts
  WHERE order_id = v_order.id
  ORDER BY created_at, id
  LIMIT 1
  FOR UPDATE;
  v_existing_debt := FOUND;

  IF NOT v_existing_debt THEN
    INSERT INTO public.customer_debts (
      customer_id, order_id, total_debt, amount_paid, remaining_balance,
      status, due_date, notes, branch_name, created_by, organization_id
    ) VALUES (
      v_customer_id, v_order.id, v_invoice.total_amount, 0,
      v_invoice.total_amount, 'OPEN', v_invoice.due_at::date,
      'Service invoice ' || v_invoice.id, 'Service', auth.uid(),
      v_invoice.organization_id
    )
    RETURNING * INTO v_debt;
  ELSIF v_debt.customer_id IS DISTINCT FROM v_customer_id
    OR ROUND(v_debt.total_debt, 2) IS DISTINCT FROM ROUND(v_invoice.total_amount, 2) THEN
    RAISE EXCEPTION 'Service invoice and receivable totals or customer do not match';
  END IF;

  UPDATE public.accounting_journals
  SET cost_of_goods_complete = true
  WHERE organization_id = v_invoice.organization_id
    AND source_type = 'ORDER_SALE'
    AND source_id = v_order.id;

  IF v_invoice.status = 'paid' AND v_debt.remaining_balance > 0 THEN
    INSERT INTO public.debt_payments (
      debt_id, amount, payment_method, notes, created_by, organization_id
    ) VALUES (
      v_debt.id, v_debt.remaining_balance, 'UNKNOWN',
      'Legacy service invoice was already marked paid; payment method is unknown',
      auth.uid(), v_invoice.organization_id
    );

    UPDATE public.customer_debts
    SET amount_paid = total_debt,
        remaining_balance = 0,
        status = 'PAID'
    WHERE id = v_debt.id;
  ELSIF NOT v_existing_debt AND v_invoice.status = 'partial' THEN
    UPDATE public.service_invoices
    SET status = 'pending',
        paid_amount = 0
    WHERE id = v_invoice.id;
  END IF;

  RETURN v_customer_id;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_service_invoice_financial_records(uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_service_invoice_from_debt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment_method text;
BEGIN
  IF NEW.order_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = NEW.order_id
    AND sales_channel = 'SERVICE';

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'PAID' AND OLD.status IS DISTINCT FROM 'PAID'
    AND v_order.status IS DISTINCT FROM 'PAID' THEN
    SELECT CASE
      WHEN COUNT(DISTINCT UPPER(payment_method)) = 1 THEN MAX(UPPER(payment_method))
      WHEN COUNT(*) > 1 THEN 'MIXED'
      ELSE 'SERVICE'
    END
    INTO v_payment_method
    FROM public.debt_payments
    WHERE debt_id = NEW.id;

    PERFORM set_config('tapkobo.verified_order_status', v_order.id::text, true);
    UPDATE public.orders
    SET status = 'PAID',
        payment_method = v_payment_method
    WHERE id = v_order.id;
  END IF;

  UPDATE public.service_invoices
  SET paid_amount = NEW.amount_paid,
      status = CASE
        WHEN NEW.status = 'PAID' THEN 'paid'
        WHEN NEW.amount_paid > 0 THEN 'partial'
        ELSE 'pending'
      END
  WHERE id::text = v_order.reference_id
    AND organization_id = NEW.organization_id
    AND status <> 'cancelled';

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_service_invoice_payment_customer_total()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.customers c
  SET total_spent = COALESCE(c.total_spent, 0) + NEW.amount,
      last_visit = NEW.created_at
  FROM public.customer_debts d
  JOIN public.orders o ON o.id = d.order_id
  WHERE d.id = NEW.debt_id
    AND o.sales_channel = 'SERVICE'
    AND c.id = d.customer_id
    AND c.organization_id = d.organization_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_service_invoice_from_debt ON public.customer_debts;
CREATE TRIGGER sync_service_invoice_from_debt
AFTER UPDATE OF amount_paid, remaining_balance, status ON public.customer_debts
FOR EACH ROW
WHEN (OLD.amount_paid IS DISTINCT FROM NEW.amount_paid
  OR OLD.remaining_balance IS DISTINCT FROM NEW.remaining_balance
  OR OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.sync_service_invoice_from_debt();

DROP TRIGGER IF EXISTS record_service_invoice_payment_customer_total ON public.debt_payments;
CREATE TRIGGER record_service_invoice_payment_customer_total
AFTER INSERT ON public.debt_payments
FOR EACH ROW
EXECUTE FUNCTION public.record_service_invoice_payment_customer_total();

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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_service public.services%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
  v_invoice public.service_invoices%ROWTYPE;
  v_customer_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_org_permission(
    auth.uid(), _organization_id, 'bookings', 'create'
  ) THEN
    RAISE EXCEPTION 'You do not have permission to create bookings for this organization.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = _booking_id
  FOR UPDATE;

  IF FOUND THEN
    SELECT * INTO v_invoice
    FROM public.service_invoices
    WHERE id = _invoice_id AND organization_id = _organization_id;

    IF v_booking.organization_id IS DISTINCT FROM _organization_id
      OR v_booking.service_id IS DISTINCT FROM _service_id
      OR v_booking.customer_name IS DISTINCT FROM BTRIM(_customer_name)
      OR v_booking.customer_email IS DISTINCT FROM NULLIF(BTRIM(_customer_email), '')
      OR v_booking.scheduled_at IS DISTINCT FROM _scheduled_at
      OR v_invoice.id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM public.jobs
        WHERE id = _job_id AND organization_id = _organization_id
          AND booking_id = _booking_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM public.orders
        WHERE reference_id = _invoice_id::text
          AND sales_channel = 'SERVICE'
          AND organization_id = _organization_id
      )
      OR NOT EXISTS (
        SELECT 1 FROM public.customer_debts d
        JOIN public.orders o ON o.id = d.order_id
        WHERE o.reference_id = _invoice_id::text
          AND o.sales_channel = 'SERVICE'
          AND o.organization_id = _organization_id
      ) THEN
      RAISE EXCEPTION 'The offline booking reference already exists with different or incomplete records and needs review.'
        USING ERRCODE = '23505';
    END IF;

    RETURN jsonb_build_object(
      'booking_id', _booking_id,
      'invoice_id', _invoice_id,
      'job_id', _job_id,
      'invoice_total', v_invoice.total_amount,
      'created', false
    );
  END IF;

  SELECT * INTO v_service
  FROM public.services
  WHERE id = _service_id
    AND organization_id = _organization_id
    AND active = true
  FOR SHARE;

  IF NOT FOUND
    OR v_service.name IS DISTINCT FROM _expected_service_name
    OR v_service.price IS DISTINCT FROM _expected_service_price
    OR v_service.duration_minutes IS DISTINCT FROM _expected_duration_minutes THEN
    RAISE EXCEPTION 'The selected service changed or is no longer active. The saved booking was kept for review.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.bookings (
    id, organization_id, customer_name, customer_email, service_id,
    scheduled_at, duration_minutes, staff_name, status, created_at
  ) VALUES (
    _booking_id, _organization_id, BTRIM(_customer_name),
    NULLIF(BTRIM(_customer_email), ''), _service_id,
    _scheduled_at, v_service.duration_minutes, NULL, 'booked', _created_at
  );

  INSERT INTO public.service_invoices (
    id, organization_id, customer_name, customer_email, status,
    total_amount, due_at, created_at
  ) VALUES (
    _invoice_id, _organization_id, BTRIM(_customer_name),
    NULLIF(BTRIM(_customer_email), ''), 'pending',
    v_service.price, _created_at + interval '7 days', _created_at
  )
  RETURNING * INTO v_invoice;

  INSERT INTO public.service_invoice_items (
    invoice_id, description, quantity, unit_price, amount
  ) VALUES (
    _invoice_id, v_service.name, 1, v_service.price, v_service.price
  );

  v_customer_id := public.ensure_service_invoice_financial_records(_invoice_id);

  UPDATE public.bookings
  SET customer_id = v_customer_id
  WHERE id = _booking_id;

  INSERT INTO public.jobs (
    id, organization_id, booking_id, service_id,
    customer_name, assigned_staff, status, notes, created_at
  ) VALUES (
    _job_id, _organization_id, _booking_id, _service_id,
    BTRIM(_customer_name), NULL, 'booked',
    'Created from booking', _created_at
  );

  RETURN jsonb_build_object(
    'booking_id', _booking_id,
    'invoice_id', _invoice_id,
    'job_id', _job_id,
    'invoice_total', v_service.price,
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

DO $$
DECLARE
  v_invoice_id uuid;
BEGIN
  UPDATE public.bookings b
  SET customer_id = (
    SELECT c.id
    FROM public.customers c
    WHERE c.organization_id = b.organization_id
      AND LOWER(c.email) = LOWER(BTRIM(b.customer_email))
    ORDER BY c.created_at, c.id
    LIMIT 1
  )
  WHERE b.customer_id IS NULL
    AND NULLIF(BTRIM(b.customer_email), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.organization_id = b.organization_id
        AND LOWER(c.email) = LOWER(BTRIM(b.customer_email))
    );

  FOR v_invoice_id IN
    SELECT id
    FROM public.service_invoices
    WHERE status IN ('pending', 'partial', 'paid')
    ORDER BY created_at, id
  LOOP
    PERFORM public.ensure_service_invoice_financial_records(v_invoice_id);
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
