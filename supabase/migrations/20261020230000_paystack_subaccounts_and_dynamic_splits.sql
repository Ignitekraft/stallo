CREATE TABLE public.provider_subaccounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('paystack', 'flutterwave')),
  provider_account_code text NOT NULL CHECK (length(btrim(provider_account_code)) > 0),
  provider_subaccount_id text NULL,
  business_name text NOT NULL CHECK (length(btrim(business_name)) > 0),
  settlement_bank_code text NOT NULL CHECK (length(btrim(settlement_bank_code)) > 0),
  account_number_masked text NOT NULL CHECK (length(btrim(account_number_masked)) > 0),
  verified_account_name text NOT NULL CHECK (length(btrim(verified_account_name)) > 0),
  terms_confirmed_at timestamptz NOT NULL,
  fee_share_percentage numeric(5, 2) NOT NULL DEFAULT 0
    CHECK (fee_share_percentage >= 0 AND fee_share_percentage <= 100),
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('PENDING', 'ACTIVE', 'INACTIVE', 'REJECTED')),
  provider_metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(provider_metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider),
  UNIQUE (provider, provider_account_code)
);

COMMENT ON TABLE public.provider_subaccounts IS
  'Provider-issued merchant payout accounts. Store only masked bank identifiers and provider account codes; never persist full account numbers or provider secrets.';

ALTER TABLE public.provider_subaccounts
  ADD CONSTRAINT provider_subaccounts_provider_subaccount_id_check
  CHECK (provider_subaccount_id IS NULL OR length(btrim(provider_subaccount_id)) > 0);

ALTER TABLE public.platform_fee_transactions
  ADD COLUMN payment_intent_id uuid,
  ADD CONSTRAINT platform_fee_transactions_intent_fkey
    FOREIGN KEY (organization_id, payment_intent_id)
    REFERENCES public.payment_intents(organization_id, id) ON DELETE RESTRICT;

ALTER TABLE public.platform_fee_transactions
  DROP CONSTRAINT IF EXISTS platform_fee_transactions_provider_check,
  ADD CONSTRAINT platform_fee_transactions_payment_reference_check
    CHECK (payment_transaction_id IS NOT NULL OR payment_intent_id IS NOT NULL)
    NOT VALID;

CREATE UNIQUE INDEX platform_fee_transactions_intent_uidx
  ON public.platform_fee_transactions (organization_id, payment_intent_id)
  WHERE payment_intent_id IS NOT NULL;

ALTER TABLE public.provider_subaccounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.provider_subaccounts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.provider_subaccounts TO authenticated;
CREATE POLICY provider_subaccounts_manager_read ON public.provider_subaccounts
  FOR SELECT TO authenticated
  USING (public.has_org_role(
    auth.uid(), organization_id,
    ARRAY['owner'::public.app_role, 'manager'::public.app_role]
  ));

CREATE OR REPLACE FUNCTION public.validate_platform_fee_rule_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rule public.platform_fee_rules;
  v_transaction public.payment_transactions;
  v_intent public.payment_intents;
  v_payment_method text;
  v_verified_at timestamptz;
  v_expected_amount numeric;
  v_order_id uuid;
  v_calculated_fee numeric;
BEGIN
  IF NEW.platform_fee_rule_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_rule
  FROM public.platform_fee_rules
  WHERE id = NEW.platform_fee_rule_id;
  IF NOT FOUND
    OR (v_rule.organization_id IS NOT NULL
      AND v_rule.organization_id <> NEW.organization_id)
    OR v_rule.currency <> NEW.currency
    OR v_rule.transaction_category <> NEW.transaction_category THEN
    RAISE EXCEPTION 'Platform fee rule scope does not match the fee transaction';
  END IF;

  IF NEW.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Platform fee payment transaction was not found';
    END IF;
    v_order_id := v_transaction.order_id;
    v_payment_method := v_transaction.payment_method;
    v_verified_at := v_transaction.verified_at;
    v_expected_amount := v_transaction.gross_amount;
    IF NEW.provider IS DISTINCT FROM v_transaction.provider THEN
      RAISE EXCEPTION 'Platform fee provider does not match its payment transaction';
    END IF;
  ELSIF NEW.payment_intent_id IS NOT NULL THEN
    SELECT * INTO v_intent
    FROM public.payment_intents
    WHERE id = NEW.payment_intent_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Platform fee payment intent was not found';
    END IF;
    v_order_id := v_intent.order_id;
    v_payment_method := v_intent.payment_method;
    v_verified_at := v_intent.created_at;
    v_expected_amount := v_intent.expected_amount;
    IF NEW.provider IS DISTINCT FROM v_intent.provider THEN
      RAISE EXCEPTION 'Platform fee provider does not match its payment intent';
    END IF;
  ELSE
    RAISE EXCEPTION 'Provider fee requires a payment intent or transaction';
  END IF;

  IF NEW.order_id <> v_order_id
    OR NEW.currency <> COALESCE(v_transaction.currency, v_intent.currency)
    OR NEW.gross_amount <> v_expected_amount THEN
    RAISE EXCEPTION 'Fee transaction must match its payment amount, currency, and order';
  END IF;
  IF v_rule.payment_method IS NOT NULL
    AND v_rule.payment_method <> v_payment_method THEN
    RAISE EXCEPTION 'Platform fee rule payment method does not match the payment';
  END IF;
  IF v_verified_at < v_rule.effective_from
    OR (v_rule.effective_until IS NOT NULL AND v_verified_at >= v_rule.effective_until) THEN
    RAISE EXCEPTION 'Platform fee rule was not effective when payment was initialized';
  END IF;

  v_calculated_fee := round(
    NEW.gross_amount * v_rule.rate_bps / 10000 + v_rule.fixed_fee,
    v_rule.minor_units
  );
  v_calculated_fee := greatest(v_calculated_fee, v_rule.minimum_fee);
  IF v_rule.maximum_fee IS NOT NULL THEN
    v_calculated_fee := least(v_calculated_fee, v_rule.maximum_fee);
  END IF;
  IF NEW.fee_amount <> v_calculated_fee THEN
    RAISE EXCEPTION 'Fee amount does not match its versioned rule and currency precision';
  END IF;

  NEW.rule_version := v_rule.rule_version;
  NEW.rule_rate_bps := v_rule.rate_bps;
  NEW.rule_fixed_fee := v_rule.fixed_fee;
  NEW.rule_minimum_fee := v_rule.minimum_fee;
  NEW.rule_maximum_fee := v_rule.maximum_fee;
  NEW.rule_minor_units := v_rule.minor_units;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_platform_fee_for_intent(
  _payment_intent_id uuid,
  _transaction_category text DEFAULT 'ORDER_PAYMENT'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_intent public.payment_intents;
  v_rule public.platform_fee_rules;
  v_fee numeric;
  v_fee_id uuid;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the service role may calculate provider payment fees';
  END IF;

  SELECT * INTO v_intent
  FROM public.payment_intents
  WHERE id = _payment_intent_id
  FOR UPDATE;
  IF NOT FOUND OR v_intent.status NOT IN ('CREATED', 'PROCESSING', 'REQUIRES_ACTION') THEN
    RAISE EXCEPTION 'Only an active payment intent can have a fee calculated';
  END IF;

  SELECT id INTO v_fee_id
  FROM public.platform_fee_transactions
  WHERE organization_id = v_intent.organization_id
    AND payment_intent_id = v_intent.id;
  IF FOUND THEN RETURN v_fee_id; END IF;

  SELECT * INTO v_rule
  FROM public.platform_fee_rules
  WHERE status = 'ACTIVE'
    AND transaction_category = _transaction_category
    AND currency = v_intent.currency
    AND (organization_id IS NULL OR organization_id = v_intent.organization_id)
    AND (payment_method IS NULL OR payment_method = v_intent.payment_method)
    AND effective_from <= v_intent.created_at
    AND (effective_until IS NULL OR v_intent.created_at < effective_until)
  ORDER BY
    (organization_id = v_intent.organization_id) DESC NULLS LAST,
    (payment_method = v_intent.payment_method) DESC NULLS LAST,
    rule_version DESC
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_fee := round(
    v_intent.expected_amount * v_rule.rate_bps / 10000 + v_rule.fixed_fee,
    v_rule.minor_units
  );
  v_fee := greatest(v_fee, v_rule.minimum_fee);
  IF v_rule.maximum_fee IS NOT NULL THEN
    v_fee := least(v_fee, v_rule.maximum_fee);
  END IF;

  INSERT INTO public.platform_fee_transactions (
    organization_id, payment_intent_id, order_id, transaction_category,
    platform_fee_rule_id, rule_version, rule_rate_bps, rule_fixed_fee,
    rule_minimum_fee, rule_maximum_fee, rule_minor_units,
    gross_amount, fee_amount, currency, provider, status
  ) VALUES (
    v_intent.organization_id, v_intent.id, v_intent.order_id, _transaction_category,
    v_rule.id, v_rule.rule_version, v_rule.rate_bps, v_rule.fixed_fee,
    v_rule.minimum_fee, v_rule.maximum_fee, v_rule.minor_units,
    v_intent.expected_amount, v_fee, v_intent.currency, v_intent.provider,
    CASE WHEN v_fee = 0 THEN 'CALCULATED' ELSE 'PENDING' END
  )
  ON CONFLICT (organization_id, payment_intent_id)
    WHERE payment_intent_id IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_fee_id;

  IF v_fee_id IS NULL THEN
    SELECT id INTO v_fee_id
    FROM public.platform_fee_transactions
    WHERE organization_id = v_intent.organization_id
      AND payment_intent_id = v_intent.id;
  END IF;
  RETURN v_fee_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_platform_fee_for_payment(
  _payment_transaction_id uuid,
  _transaction_category text DEFAULT 'ORDER_PAYMENT'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_transaction public.payment_transactions;
  v_intent public.payment_intents;
  v_fee public.platform_fee_transactions;
  v_rule public.platform_fee_rules;
  v_fee_amount numeric;
  v_fee_id uuid;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the service role may calculate provider payment fees';
  END IF;
  IF _transaction_category IS NULL OR length(btrim(_transaction_category)) = 0 THEN
    RAISE EXCEPTION 'Transaction category is required';
  END IF;

  SELECT * INTO v_transaction
  FROM public.payment_transactions
  WHERE id = _payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND
    OR lower(v_transaction.provider_status) NOT IN ('successful', 'success') THEN
    RAISE EXCEPTION 'Fees can only be linked to verified successful payments';
  END IF;

  SELECT id INTO v_fee_id
  FROM public.platform_fee_transactions
  WHERE organization_id = v_transaction.organization_id
    AND payment_transaction_id = v_transaction.id;
  IF FOUND THEN
    RETURN v_fee_id;
  END IF;

  IF v_transaction.payment_intent_id IS NOT NULL THEN
    SELECT * INTO v_fee
    FROM public.platform_fee_transactions
    WHERE organization_id = v_transaction.organization_id
      AND payment_intent_id = v_transaction.payment_intent_id
      AND transaction_category = _transaction_category
    FOR UPDATE;
    IF FOUND THEN
      SELECT * INTO v_intent
      FROM public.payment_intents
      WHERE id = v_transaction.payment_intent_id
        AND organization_id = v_transaction.organization_id;
      IF NOT FOUND
        OR v_fee.order_id <> v_transaction.order_id
        OR v_fee.gross_amount <> v_transaction.gross_amount
        OR v_fee.currency <> v_transaction.currency
        OR v_fee.provider <> v_transaction.provider
        OR v_intent.order_id <> v_transaction.order_id
        OR v_intent.expected_amount <> v_transaction.gross_amount
        OR v_intent.currency <> v_transaction.currency
        OR v_intent.provider <> v_transaction.provider
        OR v_fee.status NOT IN ('CALCULATED', 'PENDING') THEN
        RAISE EXCEPTION 'The pre-calculated platform fee does not match the verified payment';
      END IF;
      v_fee_id := v_fee.id;
      UPDATE public.platform_fee_transactions
      SET payment_transaction_id = v_transaction.id,
          provider = v_transaction.provider,
          updated_at = now()
      WHERE id = v_fee_id
        AND payment_transaction_id IS NULL
        AND status IN ('CALCULATED', 'PENDING');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The pre-calculated platform fee is already linked or not linkable';
      END IF;
      RETURN v_fee_id;
    END IF;
  END IF;

  SELECT * INTO v_rule
  FROM public.platform_fee_rules
  WHERE status = 'ACTIVE'
    AND transaction_category = _transaction_category
    AND currency = v_transaction.currency
    AND (organization_id IS NULL OR organization_id = v_transaction.organization_id)
    AND (payment_method IS NULL OR payment_method = v_transaction.payment_method)
    AND effective_from <= v_transaction.verified_at
    AND (effective_until IS NULL OR v_transaction.verified_at < effective_until)
  ORDER BY
    (organization_id = v_transaction.organization_id) DESC NULLS LAST,
    (payment_method = v_transaction.payment_method) DESC NULLS LAST,
    rule_version DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_fee_amount := round(
    v_transaction.gross_amount * v_rule.rate_bps / 10000 + v_rule.fixed_fee,
    v_rule.minor_units
  );
  v_fee_amount := greatest(v_fee_amount, v_rule.minimum_fee);
  IF v_rule.maximum_fee IS NOT NULL THEN
    v_fee_amount := least(v_fee_amount, v_rule.maximum_fee);
  END IF;

  INSERT INTO public.platform_fee_transactions (
    organization_id, payment_transaction_id, payment_intent_id, order_id,
    transaction_category, platform_fee_rule_id, rule_version, rule_rate_bps,
    rule_fixed_fee, rule_minimum_fee, rule_maximum_fee, rule_minor_units,
    gross_amount, fee_amount, currency, provider, status
  ) VALUES (
    v_transaction.organization_id, v_transaction.id, v_transaction.payment_intent_id,
    v_transaction.order_id, _transaction_category, v_rule.id, v_rule.rule_version,
    v_rule.rate_bps, v_rule.fixed_fee, v_rule.minimum_fee, v_rule.maximum_fee,
    v_rule.minor_units, v_transaction.gross_amount, v_fee_amount, v_transaction.currency,
    v_transaction.provider, CASE WHEN v_fee_amount = 0 THEN 'CALCULATED' ELSE 'PENDING' END
  )
  ON CONFLICT (organization_id, payment_transaction_id)
    WHERE payment_transaction_id IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_fee_id;

  IF v_fee_id IS NULL THEN
    SELECT id INTO v_fee_id
    FROM public.platform_fee_transactions
    WHERE organization_id = v_transaction.organization_id
      AND payment_transaction_id = v_transaction.id;
  END IF;
  RETURN v_fee_id;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_platform_fee_for_intent(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_platform_fee_for_intent(uuid, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.calculate_platform_fee_for_payment(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_platform_fee_for_payment(uuid, text)
  TO service_role;

CREATE TRIGGER provider_subaccounts_updated_at
BEFORE UPDATE ON public.provider_subaccounts
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

NOTIFY pgrst, 'reload schema';
