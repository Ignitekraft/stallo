ALTER TABLE public.payment_intents
  ADD COLUMN provider_intent_id text,
  ADD COLUMN provider_reference text,
  ADD COLUMN hosted_checkout_url text,
  ADD COLUMN payment_instruction jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(payment_instruction) = 'object');

ALTER TABLE public.organization_settings
  ADD COLUMN max_checkout_discount_rate numeric NOT NULL DEFAULT 0
    CHECK (
      max_checkout_discount_rate >= 0
      AND max_checkout_discount_rate <= 100
      AND max_checkout_discount_rate <> 'NaN'::numeric
    );

CREATE OR REPLACE FUNCTION public.validate_provider_intent_order_pricing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.orders;
  v_tax_rate numeric;
  v_max_discount_rate numeric;
  v_expected_tax numeric;
  v_max_discount numeric;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = NEW.order_id
    AND organization_id = NEW.organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment intent order does not belong to its organization';
  END IF;

  SELECT tax_rate, max_checkout_discount_rate
  INTO v_tax_rate, v_max_discount_rate
  FROM public.organization_settings
  WHERE organization_id = NEW.organization_id;
  v_tax_rate := COALESCE(v_tax_rate, 0);
  v_max_discount_rate := COALESCE(v_max_discount_rate, 0);
  v_expected_tax := ROUND(v_order.subtotal * v_tax_rate / 100, 2);
  v_max_discount := ROUND(v_order.subtotal * v_max_discount_rate / 100, 2);

  IF ROUND(v_order.tax, 2) IS DISTINCT FROM v_expected_tax THEN
    RAISE EXCEPTION 'Order tax does not match the organization tax rate';
  END IF;
  IF v_order.discount < 0 OR v_order.discount > v_max_discount THEN
    RAISE EXCEPTION 'Order discount exceeds the configured provider-checkout limit';
  END IF;
  IF v_order.discount > 0
    AND COALESCE(auth.role(), '') <> 'service_role'
    AND NOT public.has_org_role(
      auth.uid(),
      NEW.organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]::public.app_role[]
    ) THEN
    RAISE EXCEPTION 'Only an owner or manager may approve a provider-checkout discount';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_intents_order_pricing_valid
BEFORE INSERT ON public.payment_intents
FOR EACH ROW
EXECUTE FUNCTION public.validate_provider_intent_order_pricing();

CREATE OR REPLACE FUNCTION public.prevent_active_payment_order_edits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (
      SELECT 1
      FROM public.payment_intents pi
      WHERE pi.organization_id = OLD.organization_id
        AND pi.order_id = OLD.id
        AND pi.status IN ('PROCESSING', 'REQUIRES_ACTION')
    ) THEN
      RAISE EXCEPTION 'Orders with an active payment intent cannot be edited';
    END IF;
    RETURN OLD;
  END IF;
  IF (
      NEW.organization_id IS DISTINCT FROM OLD.organization_id OR
      NEW.customer_id IS DISTINCT FROM OLD.customer_id OR
      NEW.branch_name IS DISTINCT FROM OLD.branch_name OR
      NEW.subtotal IS DISTINCT FROM OLD.subtotal OR
      NEW.tax IS DISTINCT FROM OLD.tax OR
      NEW.discount IS DISTINCT FROM OLD.discount OR
      NEW.total_amount IS DISTINCT FROM OLD.total_amount
    ) AND EXISTS (
    SELECT 1
    FROM public.payment_intents pi
    WHERE pi.organization_id = OLD.organization_id
      AND pi.order_id = OLD.id
      AND pi.status IN ('PROCESSING', 'REQUIRES_ACTION')
  ) THEN
    RAISE EXCEPTION 'Orders with an active payment intent cannot be edited';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_order_edits_with_active_payment
BEFORE UPDATE OR DELETE ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.prevent_active_payment_order_edits();

CREATE OR REPLACE FUNCTION public.prevent_active_payment_order_item_edits()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (
    SELECT 1
    FROM public.payment_intents pi
    WHERE pi.organization_id = OLD.organization_id
      AND pi.order_id = OLD.order_id
      AND pi.status IN ('PROCESSING', 'REQUIRES_ACTION')
  ) THEN
    RAISE EXCEPTION 'Order items with an active payment intent cannot be edited';
  END IF;
  IF TG_OP <> 'DELETE' AND EXISTS (
    SELECT 1
    FROM public.payment_intents pi
    WHERE pi.organization_id = NEW.organization_id
      AND pi.order_id = NEW.order_id
      AND pi.status IN ('PROCESSING', 'REQUIRES_ACTION')
  ) THEN
    RAISE EXCEPTION 'Order items with an active payment intent cannot be edited';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_order_item_edits_with_active_payment
BEFORE INSERT OR UPDATE OR DELETE ON public.order_items
FOR EACH ROW
EXECUTE FUNCTION public.prevent_active_payment_order_item_edits();

CREATE OR REPLACE FUNCTION public.post_order_financial_ledger_transaction(
  _order_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.orders;
  v_transaction_id uuid;
  v_currency text;
  v_debit_account text;
  v_net_sales numeric;
  v_tax numeric;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status NOT IN ('PAID', 'DEBT') THEN
    RAISE EXCEPTION 'Only completed paid or credit orders can be posted to the financial ledger';
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role'
    AND (
      auth.uid() IS NULL
      OR NOT public.has_org_role(
        auth.uid(),
        v_order.organization_id,
        ARRAY['owner'::public.app_role, 'manager'::public.app_role, 'cashier'::public.app_role, 'staff'::public.app_role]::public.app_role[]
      )
    ) THEN
    RAISE EXCEPTION 'Not authorized to post this order to the financial ledger';
  END IF;

  SELECT id INTO v_transaction_id
  FROM public.financial_ledger_transactions
  WHERE organization_id = v_order.organization_id
    AND source_type = 'ORDER_CHECKOUT'
    AND source_id = v_order.id;
  IF FOUND THEN RETURN v_transaction_id; END IF;

  SELECT upper(currency) INTO v_currency
  FROM public.organization_settings
  WHERE organization_id = v_order.organization_id;
  v_currency := COALESCE(v_currency, 'NGN');

  v_net_sales := v_order.subtotal - v_order.discount;
  v_tax := v_order.tax;
  IF v_order.total_amount <= 0
    OR v_net_sales < 0
    OR v_tax < 0
    OR ROUND(v_net_sales + v_tax, 2) <> ROUND(v_order.total_amount, 2) THEN
    RAISE EXCEPTION 'Order amounts cannot be represented as balanced ledger entries';
  END IF;

  v_debit_account := CASE
    WHEN v_order.status = 'DEBT' THEN 'ACCOUNTS_RECEIVABLE'
    WHEN upper(v_order.payment_method) = 'CASH' THEN 'CASH_ON_HAND'
    ELSE 'PROVIDER_CLEARING'
  END;

  INSERT INTO public.financial_ledger_transactions (
    organization_id,
    currency,
    source_type,
    source_id,
    description,
    created_by
  ) VALUES (
    v_order.organization_id,
    v_currency,
    'ORDER_CHECKOUT',
    v_order.id,
    'Order ' || v_order.id || ' checkout',
    auth.uid()
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.financial_ledger_entries (
    organization_id, transaction_id, account_code, entry_type, amount, description
  ) VALUES (
    v_order.organization_id,
    v_transaction_id,
    v_debit_account,
    'DEBIT',
    v_order.total_amount,
    'Order proceeds'
  );
  IF v_net_sales > 0 THEN
    INSERT INTO public.financial_ledger_entries (
      organization_id, transaction_id, account_code, entry_type, amount, description
    ) VALUES (
      v_order.organization_id,
      v_transaction_id,
      'SALES_REVENUE',
      'CREDIT',
      v_net_sales,
      'Net sales'
    );
  END IF;
  IF v_tax > 0 THEN
    INSERT INTO public.financial_ledger_entries (
      organization_id, transaction_id, account_code, entry_type, amount, description
    ) VALUES (
      v_order.organization_id,
      v_transaction_id,
      'TAX_PAYABLE',
      'CREDIT',
      v_tax,
      'Sales tax'
    );
  END IF;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.post_order_financial_ledger_transaction(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_order_financial_ledger_transaction(uuid)
  TO service_role;

CREATE UNIQUE INDEX payment_intents_provider_reference_uidx
  ON public.payment_intents (organization_id, provider, provider_reference)
  WHERE provider_reference IS NOT NULL;

COMMENT ON COLUMN public.payment_intents.payment_instruction IS
  'Minimized, non-secret checkout instructions such as bank name, account number, and QR image. Never store provider credentials or raw customer data.';

CREATE OR REPLACE FUNCTION public.checkout_order(
  _order_id uuid,
  _payment_method text DEFAULT 'CASH'
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.orders;
  v_method text := upper(btrim(COALESCE(_payment_method, '')));
BEGIN
  IF v_method <> 'CASH' AND NOT EXISTS (
    SELECT 1
    FROM public.payment_transactions pt
    WHERE pt.order_id = _order_id
      AND pt.payment_method = v_method
  ) THEN
    RAISE EXCEPTION 'Non-cash orders require a verified provider payment transaction';
  END IF;

  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_order
  FROM public.checkout_order_internal(_order_id, v_method);
  PERFORM public.post_order_financial_ledger_transaction(_order_id);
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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_debt public.customer_debts;
BEGIN
  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_debt
  FROM public.create_debt_for_order_internal(_order_id, _due_date, _notes);
  PERFORM public.post_order_financial_ledger_transaction(_order_id);
  RETURN v_debt;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.checkout_order(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_order(uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
