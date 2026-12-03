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

CREATE OR REPLACE FUNCTION public.prevent_active_payment_order_edits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_has_active_payment boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.payment_intents pi
    WHERE pi.organization_id = OLD.organization_id
      AND pi.order_id = OLD.id
      AND (
        pi.status IN ('SUCCEEDED', 'REQUIRES_ACTION')
        OR (
          pi.status = 'PROCESSING'
          AND (
            pi.provider_intent_id IS NOT NULL
            OR pi.hosted_checkout_url IS NOT NULL
            OR pi.payment_instruction <> '{}'::jsonb
            OR pi.updated_at > now() - interval '2 minutes'
          )
        )
      )
  ) INTO v_has_active_payment;

  IF v_has_active_payment THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Orders with an active payment intent cannot be edited';
    END IF;
  END IF;
  IF v_has_active_payment AND TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.branch_name IS DISTINCT FROM OLD.branch_name
      OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
      OR NEW.tax IS DISTINCT FROM OLD.tax
      OR NEW.discount IS DISTINCT FROM OLD.discount
      OR NEW.total_amount IS DISTINCT FROM OLD.total_amount THEN
      RAISE EXCEPTION 'Orders with an active payment intent cannot be edited';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_active_payment_order_item_edits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF EXISTS (
      SELECT 1
      FROM public.payment_intents pi
      WHERE pi.organization_id = OLD.organization_id
        AND pi.order_id = OLD.order_id
        AND (
          pi.status IN ('SUCCEEDED', 'REQUIRES_ACTION')
          OR (
            pi.status = 'PROCESSING'
            AND (
              pi.provider_intent_id IS NOT NULL
              OR pi.hosted_checkout_url IS NOT NULL
              OR pi.payment_instruction <> '{}'::jsonb
              OR pi.updated_at > now() - interval '2 minutes'
            )
          )
        )
    ) THEN
      RAISE EXCEPTION 'Order items with an active payment intent cannot be edited';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' THEN
    IF EXISTS (
      SELECT 1
      FROM public.payment_intents pi
      WHERE pi.organization_id = NEW.organization_id
        AND pi.order_id = NEW.order_id
        AND (
          pi.status IN ('SUCCEEDED', 'REQUIRES_ACTION')
          OR (
            pi.status = 'PROCESSING'
            AND (
              pi.provider_intent_id IS NOT NULL
              OR pi.hosted_checkout_url IS NOT NULL
              OR pi.payment_instruction <> '{}'::jsonb
              OR pi.updated_at > now() - interval '2 minutes'
            )
          )
        )
    ) THEN
      RAISE EXCEPTION 'Order items with an active payment intent cannot be edited';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE public.payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_organization_id_order_id_fkey;

ALTER TABLE public.payment_intents
  ADD CONSTRAINT payment_intents_organization_id_order_id_fkey
  FOREIGN KEY (organization_id, order_id)
  REFERENCES public.orders(organization_id, id)
  ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.remove_uncollected_order_fee_attempts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.platform_fee_transactions fee
  WHERE fee.organization_id = OLD.organization_id
    AND fee.order_id = OLD.id
    AND fee.payment_transaction_id IS NULL
    AND fee.status IN ('CALCULATED', 'PENDING', 'FAILED');
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS remove_uncollected_order_fee_attempts ON public.orders;
CREATE TRIGGER remove_uncollected_order_fee_attempts
BEFORE DELETE ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.remove_uncollected_order_fee_attempts();

WITH stale_intents AS (
  UPDATE public.payment_intents pi
  SET status = 'FAILED',
      provider_status = 'initialization_abandoned',
      updated_at = now()
  WHERE pi.status = 'PROCESSING'
    AND pi.updated_at <= now() - interval '2 minutes'
    AND pi.provider_intent_id IS NULL
    AND pi.hosted_checkout_url IS NULL
    AND pi.payment_instruction = '{}'::jsonb
    AND NOT EXISTS (
      SELECT 1
      FROM public.payment_transactions pt
      WHERE pt.organization_id = pi.organization_id
        AND pt.payment_intent_id = pi.id
    )
  RETURNING pi.organization_id, pi.id
)
UPDATE public.platform_fee_transactions fee
SET status = 'FAILED',
    updated_at = now()
FROM stale_intents si
WHERE fee.organization_id = si.organization_id
  AND fee.payment_intent_id = si.id
  AND fee.status = 'PENDING'
  AND fee.payment_transaction_id IS NULL;

NOTIFY pgrst, 'reload schema';
