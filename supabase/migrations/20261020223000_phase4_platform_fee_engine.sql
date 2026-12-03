ALTER TABLE public.platform_fee_rules
  ADD COLUMN minor_units smallint NOT NULL DEFAULT 2;

UPDATE public.platform_fee_rules AS rule
SET minor_units = (
  SELECT p.minor_units
  FROM generate_series(0, 6) AS p(minor_units)
  WHERE round(rule.fixed_fee, p.minor_units) = rule.fixed_fee
    AND round(rule.minimum_fee, p.minor_units) = rule.minimum_fee
    AND (rule.maximum_fee IS NULL OR round(rule.maximum_fee, p.minor_units) = rule.maximum_fee)
  ORDER BY p.minor_units
  LIMIT 1
);

ALTER TABLE public.platform_fee_rules
  ADD CONSTRAINT platform_fee_rules_minor_units_check
    CHECK (minor_units BETWEEN 0 AND 6),
  ADD CONSTRAINT platform_fee_rules_amount_precision_check
    CHECK (
      round(fixed_fee, minor_units) = fixed_fee
      AND round(minimum_fee, minor_units) = minimum_fee
      AND (maximum_fee IS NULL OR round(maximum_fee, minor_units) = maximum_fee)
    );

ALTER TABLE public.platform_fee_transactions
  ADD COLUMN provider text,
  ADD COLUMN provider_processing_fee numeric(20, 6)
    CHECK (provider_processing_fee IS NULL OR
      (provider_processing_fee >= 0 AND provider_processing_fee <> 'NaN'::numeric)),
  ADD COLUMN collected_amount numeric(20, 6) NOT NULL DEFAULT 0
    CHECK (collected_amount >= 0 AND collected_amount <> 'NaN'::numeric),
  ADD COLUMN merchant_proceeds numeric(20, 6)
    CHECK (merchant_proceeds IS NULL OR merchant_proceeds <> 'NaN'::numeric),
  ADD COLUMN provider_settlement_reference text,
  ADD COLUMN rule_minor_units smallint
    CHECK (rule_minor_units BETWEEN 0 AND 6);

UPDATE public.platform_fee_transactions AS fee
SET provider = transaction.provider,
    collected_amount = CASE WHEN fee.status = 'COLLECTED' THEN fee.fee_amount ELSE 0 END,
    rule_minor_units = CASE WHEN fee.platform_fee_rule_id IS NOT NULL THEN 6 ELSE NULL END
FROM public.payment_transactions AS transaction
WHERE transaction.id = fee.payment_transaction_id
  AND transaction.organization_id = fee.organization_id;

UPDATE public.platform_fee_transactions
SET rule_minor_units = 6
WHERE platform_fee_rule_id IS NOT NULL
  AND rule_minor_units IS NULL;

ALTER TABLE public.platform_fee_transactions
  ADD CONSTRAINT platform_fee_transactions_rule_precision_check
    CHECK (
      platform_fee_rule_id IS NULL
      OR (rule_minor_units IS NOT NULL AND round(fee_amount, rule_minor_units) = fee_amount)
    ),
  ADD CONSTRAINT platform_fee_transactions_provider_check
    CHECK (payment_transaction_id IS NULL OR provider IS NOT NULL);

CREATE UNIQUE INDEX platform_fee_transactions_payment_uidx
  ON public.platform_fee_transactions (organization_id, payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;

ALTER TABLE public.settlement_records
  DROP CONSTRAINT IF EXISTS settlement_records_check;

ALTER TABLE public.settlement_records
  ADD COLUMN expected_net_amount numeric(20, 6)
    GENERATED ALWAYS AS (gross_amount - provider_fees - platform_fees) STORED,
  ADD COLUMN settlement_difference numeric(20, 6)
    GENERATED ALWAYS AS (net_amount - (gross_amount - provider_fees - platform_fees)) STORED;

ALTER TABLE public.settlement_record_items
  DROP CONSTRAINT IF EXISTS settlement_record_items_check;

ALTER TABLE public.settlement_record_items
  ADD COLUMN expected_net_amount numeric(20, 6)
    GENERATED ALWAYS AS (gross_amount - provider_fees - platform_fees) STORED,
  ADD COLUMN settlement_difference numeric(20, 6)
    GENERATED ALWAYS AS (net_amount - (gross_amount - provider_fees - platform_fees)) STORED,
  ADD COLUMN platform_fee_transaction_id uuid,
  ADD CONSTRAINT settlement_record_items_platform_fee_fkey
    FOREIGN KEY (organization_id, platform_fee_transaction_id)
    REFERENCES public.platform_fee_transactions(organization_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT settlement_record_items_fee_transaction_uidx
    UNIQUE (organization_id, platform_fee_transaction_id);

CREATE OR REPLACE FUNCTION public.validate_platform_fee_rule_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rule public.platform_fee_rules;
  v_payment_transaction public.payment_transactions;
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
  IF v_rule.payment_method IS NOT NULL THEN
    SELECT * INTO v_payment_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND OR v_payment_transaction.payment_method <> v_rule.payment_method THEN
      RAISE EXCEPTION 'Platform fee rule payment method does not match the payment transaction';
    END IF;
  END IF;

  IF NEW.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_payment_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR v_payment_transaction.order_id <> NEW.order_id
      OR v_payment_transaction.currency <> NEW.currency
      OR v_payment_transaction.gross_amount <> NEW.gross_amount THEN
      RAISE EXCEPTION 'Fee transaction must match its payment transaction';
    END IF;
  END IF;
  IF COALESCE(v_payment_transaction.verified_at, NEW.created_at) < v_rule.effective_from
    OR (v_rule.effective_until IS NOT NULL
      AND COALESCE(v_payment_transaction.verified_at, NEW.created_at) >= v_rule.effective_until) THEN
    RAISE EXCEPTION 'Platform fee rule was not effective when the payment was verified';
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

  IF (NEW.rule_version IS NOT NULL AND NEW.rule_version <> v_rule.rule_version)
    OR (NEW.rule_rate_bps IS NOT NULL AND NEW.rule_rate_bps <> v_rule.rate_bps)
    OR (NEW.rule_fixed_fee IS NOT NULL AND NEW.rule_fixed_fee <> v_rule.fixed_fee)
    OR (NEW.rule_minimum_fee IS NOT NULL AND NEW.rule_minimum_fee <> v_rule.minimum_fee)
    OR (NEW.rule_maximum_fee IS NOT NULL AND NEW.rule_maximum_fee <> v_rule.maximum_fee)
    OR (NEW.rule_minor_units IS NOT NULL AND NEW.rule_minor_units <> v_rule.minor_units) THEN
    RAISE EXCEPTION 'Fee rule snapshot does not match the selected rule version';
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
  v_rule public.platform_fee_rules;
  v_fee numeric;
  v_fee_transaction_id uuid;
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
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verified payment transaction was not found';
  END IF;
  IF lower(v_transaction.provider_status) NOT IN ('successful', 'success') THEN
    RAISE EXCEPTION 'Fees can only be calculated for verified successful payments';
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

  v_fee := round(
    v_transaction.gross_amount * v_rule.rate_bps / 10000 + v_rule.fixed_fee,
    v_rule.minor_units
  );
  v_fee := greatest(v_fee, v_rule.minimum_fee);
  IF v_rule.maximum_fee IS NOT NULL THEN
    v_fee := least(v_fee, v_rule.maximum_fee);
  END IF;

  INSERT INTO public.platform_fee_transactions (
    organization_id,
    payment_transaction_id,
    order_id,
    transaction_category,
    platform_fee_rule_id,
    rule_version,
    rule_rate_bps,
    rule_fixed_fee,
    rule_minimum_fee,
    rule_maximum_fee,
    rule_minor_units,
    gross_amount,
    fee_amount,
    currency,
    provider,
    status
  ) VALUES (
    v_transaction.organization_id,
    v_transaction.id,
    v_transaction.order_id,
    _transaction_category,
    v_rule.id,
    v_rule.rule_version,
    v_rule.rate_bps,
    v_rule.fixed_fee,
    v_rule.minimum_fee,
    v_rule.maximum_fee,
    v_rule.minor_units,
    v_transaction.gross_amount,
    v_fee,
    v_transaction.currency,
    v_transaction.provider,
    CASE WHEN v_fee = 0 THEN 'CALCULATED' ELSE 'PENDING' END
  )
  ON CONFLICT (organization_id, payment_transaction_id)
    WHERE payment_transaction_id IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_fee_transaction_id;

  IF v_fee_transaction_id IS NULL THEN
    SELECT id INTO v_fee_transaction_id
    FROM public.platform_fee_transactions
    WHERE organization_id = v_transaction.organization_id
      AND payment_transaction_id = v_transaction.id;
  END IF;
  RETURN v_fee_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_platform_fee_for_payment(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_platform_fee_for_payment(uuid, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.validate_settlement_record_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_settlement public.settlement_records;
  v_transaction public.payment_transactions;
  v_fee public.platform_fee_transactions;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM 1
    FROM public.settlement_records
    WHERE id = OLD.settlement_record_id
      AND organization_id = OLD.organization_id
    FOR UPDATE;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.settlement_record_id IS DISTINCT FROM OLD.settlement_record_id
    OR NEW.payment_transaction_id IS DISTINCT FROM OLD.payment_transaction_id
    OR NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id
  ) THEN
    RAISE EXCEPTION 'Settlement item ownership and transaction association are immutable';
  END IF;

  SELECT * INTO v_settlement
  FROM public.settlement_records
  WHERE id = NEW.settlement_record_id
    AND organization_id = NEW.organization_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Settlement item must belong to an existing settlement record';
  END IF;

  IF NEW.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_transaction
    FROM public.payment_transactions
    WHERE id = NEW.payment_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR v_transaction.provider <> v_settlement.provider
      OR v_transaction.currency <> v_settlement.currency
      OR v_transaction.provider_transaction_id <> NEW.provider_transaction_id
      OR v_transaction.gross_amount <> NEW.gross_amount
      OR (v_settlement.financial_account_id IS NOT NULL
        AND v_transaction.financial_account_id IS DISTINCT FROM v_settlement.financial_account_id) THEN
      RAISE EXCEPTION 'Settlement item must match its provider transaction and settlement account';
    END IF;
  END IF;

  IF NEW.platform_fee_transaction_id IS NOT NULL THEN
    SELECT * INTO v_fee
    FROM public.platform_fee_transactions
    WHERE id = NEW.platform_fee_transaction_id
      AND organization_id = NEW.organization_id;
    IF NOT FOUND
      OR v_fee.payment_transaction_id IS DISTINCT FROM NEW.payment_transaction_id
      OR v_fee.provider <> v_settlement.provider
      OR v_fee.currency <> v_settlement.currency THEN
      RAISE EXCEPTION 'Settlement platform fee must match its calculated payment fee';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_platform_fee_settlement_item(
  _settlement_item_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_item public.settlement_record_items;
  v_settlement public.settlement_records;
  v_fee public.platform_fee_transactions;
  v_ledger_id uuid;
  v_reversal_entries jsonb;
BEGIN
  SELECT * INTO v_item
  FROM public.settlement_record_items
  WHERE id = _settlement_item_id;
  IF NOT FOUND OR v_item.platform_fee_transaction_id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_settlement
  FROM public.settlement_records
  WHERE id = v_item.settlement_record_id
    AND organization_id = v_item.organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Settlement record for fee evidence was not found';
  END IF;

  UPDATE public.platform_fee_transactions
  SET provider_processing_fee = v_item.provider_fees,
      merchant_proceeds = CASE
        WHEN v_settlement.status = 'SETTLED' THEN v_item.net_amount
        ELSE merchant_proceeds
      END,
      provider_settlement_reference = v_settlement.provider_settlement_id,
      collected_amount = CASE
        WHEN v_settlement.status = 'SETTLED' THEN v_item.platform_fees
        ELSE collected_amount
      END,
      status = CASE
        WHEN v_settlement.status = 'REVERSED' AND collected_amount > 0 THEN 'REVERSED'
        WHEN v_settlement.status = 'FAILED' AND status = 'PENDING' THEN 'FAILED'
        WHEN v_settlement.status = 'SETTLED'
          AND v_item.platform_fees = fee_amount AND fee_amount > 0 THEN 'COLLECTED'
        WHEN v_settlement.status = 'SETTLED'
          AND v_item.platform_fees > 0 AND v_item.platform_fees <> fee_amount THEN 'ADJUSTED'
        ELSE status
      END,
      collected_at = CASE
        WHEN v_settlement.status = 'SETTLED' AND v_item.platform_fees > 0
          THEN COALESCE(collected_at, v_settlement.settled_at, now())
        ELSE collected_at
      END,
      reversal_reference = CASE
        WHEN v_settlement.status = 'REVERSED' AND collected_amount > 0
          THEN v_settlement.provider_settlement_id
        ELSE reversal_reference
      END,
      updated_at = now()
  WHERE id = v_item.platform_fee_transaction_id
    AND organization_id = v_item.organization_id
  RETURNING * INTO v_fee;

  IF v_settlement.status = 'SETTLED' AND v_item.platform_fees > 0 THEN
    SELECT id INTO v_ledger_id
    FROM public.financial_ledger_transactions
    WHERE organization_id = v_fee.organization_id
      AND source_type = 'PLATFORM_FEE_COLLECTION'
      AND source_id = v_fee.id;
    IF NOT FOUND THEN
      PERFORM public.post_financial_ledger_transaction(
        v_fee.organization_id,
        v_fee.currency,
        'PLATFORM_FEE_COLLECTION',
        v_fee.id,
        'Provider-confirmed platform fee collection',
        jsonb_build_array(
          jsonb_build_object(
            'account_code', 'PLATFORM_FEE_EXPENSE',
            'entry_type', 'DEBIT',
            'amount', v_item.platform_fees,
            'description', 'TapKobo platform fee'
          ),
          jsonb_build_object(
            'account_code', 'PROVIDER_CLEARING',
            'entry_type', 'CREDIT',
            'amount', v_item.platform_fees,
            'description', 'Platform fee withheld from settlement'
          )
        )
      );
    END IF;
  ELSIF v_settlement.status = 'REVERSED' THEN
    SELECT id INTO v_ledger_id
    FROM public.financial_ledger_transactions
    WHERE organization_id = v_fee.organization_id
      AND source_type = 'PLATFORM_FEE_COLLECTION'
      AND source_id = v_fee.id;
    IF FOUND AND NOT EXISTS (
      SELECT 1
      FROM public.financial_ledger_transactions
      WHERE organization_id = v_fee.organization_id
        AND reversal_of = v_ledger_id
    ) THEN
      SELECT jsonb_agg(jsonb_build_object(
        'account_code', entry.account_code,
        'entry_type', CASE entry.entry_type WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
        'amount', entry.amount,
        'description', 'Reversal of ' || COALESCE(entry.description, 'platform fee collection')
      ))
      INTO v_reversal_entries
      FROM public.financial_ledger_entries AS entry
      WHERE entry.organization_id = v_fee.organization_id
        AND entry.transaction_id = v_ledger_id;

      PERFORM public.post_financial_ledger_transaction(
        v_fee.organization_id,
        v_fee.currency,
        'PLATFORM_FEE_REVERSAL',
        v_fee.id,
        'Provider-confirmed platform fee reversal',
        v_reversal_entries,
        v_ledger_id
      );
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_settlement_item_to_platform_fee()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'settlement_records' THEN
    PERFORM public.apply_platform_fee_settlement_item(item.id)
    FROM public.settlement_record_items item
    WHERE item.settlement_record_id = NEW.id
      AND item.organization_id = NEW.organization_id;
  ELSIF TG_OP = 'DELETE' THEN
    RETURN NULL;
  ELSE
    PERFORM public.apply_platform_fee_settlement_item(NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER settlement_items_apply_platform_fee
AFTER INSERT OR UPDATE ON public.settlement_record_items
FOR EACH ROW EXECUTE FUNCTION public.apply_settlement_item_to_platform_fee();

CREATE TRIGGER settlement_records_apply_platform_fee
AFTER UPDATE OF status ON public.settlement_records
FOR EACH ROW EXECUTE FUNCTION public.apply_settlement_item_to_platform_fee();

REVOKE ALL ON FUNCTION public.apply_platform_fee_settlement_item(uuid)
  FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.calculate_platform_fee_for_payment(uuid, text) IS
  'Server-only idempotent fee calculation. Selects the effective merchant override or global rule, applies exact numeric arithmetic with configured currency minor units, and stores the immutable rule snapshot.';

COMMENT ON COLUMN public.platform_fee_transactions.status IS
  'CALCULATED means computed only; PENDING means payable but not confirmed collected; COLLECTED requires settled provider evidence; FAILED, REVERSED, and ADJUSTED represent later lifecycle outcomes.';

COMMENT ON COLUMN public.settlement_record_items.net_amount IS
  'Provider-reported settlement proceeds. It may differ from gross less reported fees; see expected_net_amount and settlement_difference.';

COMMENT ON COLUMN public.platform_fee_transactions.merchant_proceeds IS
  'Merchant proceeds reported by authoritative settlement evidence; NULL until reported.';

NOTIFY pgrst, 'reload schema';
