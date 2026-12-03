ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS billing_period text NOT NULL DEFAULT 'monthly';

CREATE TABLE public.subscription_tiers (
  code text PRIMARY KEY,
  name text NOT NULL,
  price_ngn numeric(12, 2) NOT NULL CHECK (price_ngn > 0),
  max_inventory_items integer CHECK (max_inventory_items IS NULL OR max_inventory_items > 0),
  max_branches integer NOT NULL CHECK (max_branches > 0),
  vtu_zero_markup boolean NOT NULL DEFAULT true,
  subaccount_id text NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);

INSERT INTO public.subscription_tiers
  (code, name, price_ngn, max_inventory_items, max_branches, vtu_zero_markup, subaccount_id, is_active)
VALUES
  ('tier_1', 'Tier 1', 3625.00, 100, 1, true, 'RS_1D2071411A8E2D796FA1BC86A242DE42', true),
  ('tier_2', 'Tier 2', 9545.00, 1000, 3, true, 'RS_1D2071411A8E2D796FA1BC86A242DE42', true),
  ('tier_3', 'Tier 3', 24720.00, NULL, 10, true, 'RS_1D2071411A8E2D796FA1BC86A242DE42', true)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  price_ngn = EXCLUDED.price_ngn,
  max_inventory_items = EXCLUDED.max_inventory_items,
  max_branches = EXCLUDED.max_branches,
  vtu_zero_markup = EXCLUDED.vtu_zero_markup,
  subaccount_id = EXCLUDED.subaccount_id,
  is_active = EXCLUDED.is_active;

CREATE TABLE public.merchant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  tier_code text NOT NULL REFERENCES public.subscription_tiers(code),
  subaccount_id text NOT NULL,
  expected_amount_ngn numeric(12, 2) NOT NULL CHECK (expected_amount_ngn > 0),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'expired', 'past_due', 'cancelled')),
  tx_ref text UNIQUE NOT NULL,
  idempotency_key text NOT NULL,
  checkout_url text,
  initialization_error text,
  flw_transaction_id text,
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, idempotency_key)
);

CREATE INDEX merchant_subscriptions_entitlement_idx
  ON public.merchant_subscriptions (merchant_id, status, current_period_end DESC);
CREATE UNIQUE INDEX merchant_subscriptions_one_pending_idx
  ON public.merchant_subscriptions (merchant_id)
  WHERE status = 'pending';
CREATE UNIQUE INDEX merchant_subscriptions_flw_transaction_idx
  ON public.merchant_subscriptions (flw_transaction_id)
  WHERE flw_transaction_id IS NOT NULL;

CREATE TABLE public.webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'flutterwave',
  event_key text UNIQUE NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.subscription_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.subscription_tiers, public.merchant_subscriptions, public.webhook_events
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscription_tiers, public.merchant_subscriptions, public.webhook_events
  TO service_role;

CREATE OR REPLACE FUNCTION public.process_subscription_payment(
  _tx_ref text,
  _event_key text,
  _payload jsonb,
  _transaction_id text,
  _amount numeric,
  _currency text,
  _payment_status text,
  _verified_success boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_subscription public.merchant_subscriptions;
  v_event_id uuid;
  v_now timestamptz := now();
  v_period_end timestamptz;
BEGIN
  INSERT INTO public.webhook_events (event_key, payload)
  VALUES (_event_key, COALESCE(_payload, '{}'::jsonb))
  ON CONFLICT (event_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    RETURN jsonb_build_object('result', 'duplicate');
  END IF;

  SELECT * INTO v_subscription
  FROM public.merchant_subscriptions
  WHERE tx_ref = _tx_ref
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'not_found');
  END IF;

  IF v_subscription.status = 'active'
     AND v_subscription.current_period_end > v_now THEN
    RETURN jsonb_build_object('result', 'already_active');
  END IF;

  IF v_subscription.status <> 'pending' THEN
    RETURN jsonb_build_object('result', 'not_pending');
  END IF;

  IF lower(COALESCE(_payment_status, '')) <> 'successful' THEN
    UPDATE public.merchant_subscriptions
    SET status = 'cancelled', updated_at = v_now
    WHERE id = v_subscription.id;
    RETURN jsonb_build_object('result', 'payment_not_successful');
  END IF;

  IF NOT COALESCE(_verified_success, false)
     OR _transaction_id IS NULL
     OR _currency IS DISTINCT FROM 'NGN'
     OR _amount IS NULL THEN
    RETURN jsonb_build_object('result', 'verification_failed');
  END IF;

  IF _amount IS DISTINCT FROM v_subscription.expected_amount_ngn THEN
    RETURN jsonb_build_object('result', 'amount_mismatch');
  END IF;

  UPDATE public.merchant_subscriptions
  SET status = 'expired', updated_at = v_now
  WHERE merchant_id = v_subscription.merchant_id
    AND status = 'active'
    AND id <> v_subscription.id;

  v_period_end := v_now + interval '30 days';
  UPDATE public.merchant_subscriptions
  SET status = 'active',
      flw_transaction_id = _transaction_id,
      current_period_start = v_now,
      current_period_end = v_period_end,
      initialization_error = NULL,
      updated_at = v_now
  WHERE id = v_subscription.id;

  UPDATE public.organizations
  SET plan = v_subscription.tier_code,
      subscription_status = 'active',
      billing_period = 'monthly',
      expires_at = v_period_end,
      updated_at = v_now
  WHERE id = v_subscription.merchant_id;

  RETURN jsonb_build_object(
    'result', 'activated',
    'tier_code', v_subscription.tier_code,
    'current_period_end', v_period_end
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_subscription_payment(text, text, jsonb, text, numeric, text, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_subscription_payment(text, text, jsonb, text, numeric, text, text, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_subscription_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer;
  v_current_count integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id THEN
    RETURN NEW;
  END IF;

  IF NEW.organization_id IS NULL THEN
    RAISE EXCEPTION 'SUBSCRIPTION_REQUIRED';
  END IF;

  IF TG_OP = 'INSERT' AND TG_TABLE_NAME = 'products' THEN
    IF EXISTS (
      SELECT 1 FROM public.products
      WHERE organization_id = NEW.organization_id
        AND sku = NEW.sku
    ) THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'INSERT' AND TG_TABLE_NAME = 'branches' THEN
    IF EXISTS (
      SELECT 1 FROM public.branches
      WHERE organization_id = NEW.organization_id
        AND name = NEW.name
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM 1
  FROM public.organizations
  WHERE id = NEW.organization_id
  FOR UPDATE;

  IF TG_TABLE_NAME = 'branches' THEN
    SELECT st.max_branches INTO v_limit
    FROM public.merchant_subscriptions AS ms
    JOIN public.subscription_tiers AS st ON st.code = ms.tier_code
    WHERE ms.merchant_id = NEW.organization_id
      AND ms.status = 'active'
      AND ms.current_period_end > now()
    ORDER BY ms.current_period_end DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SUBSCRIPTION_REQUIRED';
    END IF;

    SELECT count(*)::integer INTO v_current_count
    FROM public.branches
    WHERE organization_id = NEW.organization_id;
    IF v_current_count >= v_limit THEN
      RAISE EXCEPTION 'BRANCH_LIMIT_REACHED: %', v_limit;
    END IF;
  ELSIF TG_TABLE_NAME = 'products' THEN
    SELECT st.max_inventory_items INTO v_limit
    FROM public.merchant_subscriptions AS ms
    JOIN public.subscription_tiers AS st ON st.code = ms.tier_code
    WHERE ms.merchant_id = NEW.organization_id
      AND ms.status = 'active'
      AND ms.current_period_end > now()
    ORDER BY ms.current_period_end DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SUBSCRIPTION_REQUIRED';
    END IF;

    IF v_limit IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.products
      WHERE organization_id = NEW.organization_id;
      IF v_current_count >= v_limit THEN
        RAISE EXCEPTION 'INVENTORY_LIMIT_REACHED: %', v_limit;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_branch_subscription_capacity
BEFORE INSERT OR UPDATE ON public.branches
FOR EACH ROW EXECUTE FUNCTION public.enforce_subscription_capacity();

CREATE TRIGGER enforce_product_subscription_capacity
BEFORE INSERT OR UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.enforce_subscription_capacity();

CREATE TABLE public.manual_bank_transfer_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.manual_bank_transfer_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_bank_transfer_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.manual_bank_transfer_confirmations TO service_role;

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
    WHEN EXISTS (
      SELECT 1
      FROM public.manual_bank_transfer_confirmations
      WHERE order_id = v_order.id
    ) THEN 'BANK_TRANSFER_CLEARING'
    ELSE 'PROVIDER_CLEARING'
  END;

  INSERT INTO public.financial_ledger_transactions (
    organization_id, currency, source_type, source_id, description, created_by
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
    v_order.organization_id, v_transaction_id, v_debit_account, 'DEBIT',
    v_order.total_amount, 'Order proceeds'
  );
  IF v_net_sales > 0 THEN
    INSERT INTO public.financial_ledger_entries (
      organization_id, transaction_id, account_code, entry_type, amount, description
    ) VALUES (
      v_order.organization_id, v_transaction_id, 'SALES_REVENUE', 'CREDIT',
      v_net_sales, 'Net sales'
    );
  END IF;
  IF v_tax > 0 THEN
    INSERT INTO public.financial_ledger_entries (
      organization_id, transaction_id, account_code, entry_type, amount, description
    ) VALUES (
      v_order.organization_id, v_transaction_id, 'TAX_PAYABLE', 'CREDIT',
      v_tax, 'Sales tax'
    );
  END IF;

  RETURN v_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_manual_bank_transfer(_order_id uuid)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

  IF NOT FOUND OR v_order.payment_method <> 'TRANSFER' OR v_order.status <> 'PENDING' THEN
    RAISE EXCEPTION 'BANK_TRANSFER_ORDER_NOT_PENDING';
  END IF;

  IF NOT public.has_org_permission(auth.uid(), v_order.organization_id, 'pos', 'approve') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_completed
  FROM public.checkout_order_internal(_order_id, 'TRANSFER');

  INSERT INTO public.manual_bank_transfer_confirmations
    (organization_id, order_id, confirmed_by)
  VALUES (v_order.organization_id, _order_id, auth.uid());

  PERFORM public.post_order_financial_ledger_transaction(_order_id);

  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_manual_bank_transfer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_manual_bank_transfer(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
