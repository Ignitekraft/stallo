CREATE TABLE public.unmatched_provider_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES public.organizations(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (length(btrim(provider)) > 0),
  merchant_account_id text,
  provider_transaction_id text NOT NULL CHECK (length(btrim(provider_transaction_id)) > 0),
  provider_reference text,
  payment_method text NOT NULL CHECK (payment_method IN ('NQR', 'BANK_TRANSFER', 'CARD')),
  provider_status text NOT NULL CHECK (length(btrim(provider_status)) > 0),
  amount numeric(20, 6) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  match_reason text NOT NULL CHECK (length(btrim(match_reason)) > 0),
  provider_event_id text,
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(event_data) = 'object'),
  resolved_order_id uuid,
  payment_transaction_id uuid,
  resolved_by uuid,
  resolution_reason text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, resolved_order_id)
    REFERENCES public.orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, payment_transaction_id)
    REFERENCES public.payment_transactions(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (resolved_by) REFERENCES auth.users(id) ON DELETE RESTRICT,
  CHECK (
    (resolved_at IS NULL AND resolved_order_id IS NULL AND payment_transaction_id IS NULL
      AND resolved_by IS NULL AND resolution_reason IS NULL)
    OR
    (resolved_at IS NOT NULL AND resolved_order_id IS NOT NULL AND payment_transaction_id IS NOT NULL
      AND resolved_by IS NOT NULL AND length(btrim(resolution_reason)) >= 10)
  )
);

CREATE UNIQUE INDEX unmatched_provider_transactions_provider_tx_uidx
  ON public.unmatched_provider_transactions (provider, provider_transaction_id);
CREATE INDEX unmatched_provider_transactions_open_idx
  ON public.unmatched_provider_transactions (organization_id, created_at DESC)
  WHERE resolved_at IS NULL;

ALTER TABLE public.unmatched_provider_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.unmatched_provider_transactions FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.resolve_unmatched_provider_transaction(
  _unmatched_transaction_id uuid,
  _organization_id uuid,
  _order_id uuid,
  _actor_id uuid,
  _reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_unmatched public.unmatched_provider_transactions;
  v_order public.orders;
  v_order_currency text;
  v_transaction_id uuid;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only the service role may resolve unmatched provider payments';
  END IF;
  IF _actor_id IS NULL OR _reason IS NULL OR length(btrim(_reason)) < 10 THEN
    RAISE EXCEPTION 'A reconciler and a reason of at least 10 characters are required';
  END IF;

  SELECT * INTO v_unmatched
  FROM public.unmatched_provider_transactions
  WHERE id = _unmatched_transaction_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unmatched provider transaction was not found';
  END IF;
  IF v_unmatched.resolved_at IS NOT NULL THEN
    IF v_unmatched.organization_id = _organization_id
      AND v_unmatched.resolved_order_id = _order_id THEN
      RETURN v_unmatched.payment_transaction_id;
    END IF;
    RAISE EXCEPTION 'Unmatched provider transaction has already been reconciled';
  END IF;
  IF v_unmatched.organization_id IS NOT NULL
    AND v_unmatched.organization_id <> _organization_id THEN
    RAISE EXCEPTION 'Unmatched provider transaction belongs to a different organization';
  END IF;
  IF NOT (
    public.has_org_role(
      _actor_id,
      _organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
    OR public.is_platform_admin(_actor_id)
  ) THEN
    RAISE EXCEPTION 'Actor is not authorized to reconcile this payment';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
    AND organization_id = _organization_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'PENDING' OR v_order.is_parked THEN
    RAISE EXCEPTION 'Only a pending, non-parked order can receive a reconciled payment';
  END IF;
  SELECT currency INTO v_order_currency
  FROM public.organization_settings
  WHERE organization_id = _organization_id;
  IF v_order.total_amount <> v_unmatched.amount
    OR v_order_currency IS DISTINCT FROM v_unmatched.currency THEN
    RAISE EXCEPTION 'Order amount and currency must exactly match the verified payment';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.payment_transactions
    WHERE provider = v_unmatched.provider
      AND provider_transaction_id = v_unmatched.provider_transaction_id
  ) THEN
    RAISE EXCEPTION 'Provider transaction has already been applied';
  END IF;

  INSERT INTO public.payment_transactions (
    organization_id, order_id, provider, provider_transaction_id,
    provider_reference, payment_method, currency, gross_amount,
    provider_status, verified_at
  ) VALUES (
    _organization_id, v_order.id, v_unmatched.provider,
    v_unmatched.provider_transaction_id, v_unmatched.provider_reference,
    v_unmatched.payment_method, v_unmatched.currency, v_unmatched.amount,
    v_unmatched.provider_status, now()
  )
  RETURNING id INTO v_transaction_id;

  UPDATE public.unmatched_provider_transactions
  SET organization_id = _organization_id,
      resolved_order_id = v_order.id,
      payment_transaction_id = v_transaction_id,
      resolved_by = _actor_id,
      resolution_reason = btrim(_reason),
      resolved_at = now()
  WHERE id = v_unmatched.id;

  PERFORM public.checkout_order(v_order.id, v_unmatched.payment_method);
  PERFORM public.calculate_platform_fee_for_payment(v_transaction_id, 'ORDER_PAYMENT');

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_unmatched_provider_transaction(uuid, uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_unmatched_provider_transaction(uuid, uuid, uuid, uuid, text)
  TO service_role;

COMMENT ON TABLE public.unmatched_provider_transactions IS
  'Provider-verified successful payments that could not be safely matched automatically. Unresolved rows retain minimized evidence and require an authorized, reasoned, exact amount/currency reconciliation before an order is paid.';

NOTIFY pgrst, 'reload schema';
