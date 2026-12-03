UPDATE public.subscription_tiers
SET name = CASE code
  WHEN 'tier_1' THEN 'Starter'
  WHEN 'tier_2' THEN 'Growth'
  WHEN 'tier_3' THEN 'Enterprise'
  ELSE name
END
WHERE code IN ('tier_1', 'tier_2', 'tier_3');

UPDATE public.merchant_subscriptions
SET status = 'cancelled',
    updated_at = now()
WHERE status = 'pending';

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

  IF v_subscription.status NOT IN ('pending', 'cancelled') THEN
    RETURN jsonb_build_object('result', 'not_payable');
  END IF;

  IF lower(COALESCE(_payment_status, '')) <> 'successful' THEN
    UPDATE public.merchant_subscriptions
    SET status = 'cancelled', updated_at = v_now
    WHERE id = v_subscription.id
      AND status = 'pending';
    RETURN jsonb_build_object('result', 'payment_not_successful');
  END IF;

  IF NOT COALESCE(_verified_success, false)
     OR _transaction_id IS NULL
     OR _currency IS DISTINCT FROM 'NGN'
     OR _amount IS NULL THEN
    UPDATE public.merchant_subscriptions
    SET status = 'cancelled', updated_at = v_now
    WHERE id = v_subscription.id
      AND status = 'pending';
    RETURN jsonb_build_object('result', 'verification_failed');
  END IF;

  IF _amount IS DISTINCT FROM v_subscription.expected_amount_ngn THEN
    UPDATE public.merchant_subscriptions
    SET status = 'cancelled', updated_at = v_now
    WHERE id = v_subscription.id
      AND status = 'pending';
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

NOTIFY pgrst, 'reload schema';
