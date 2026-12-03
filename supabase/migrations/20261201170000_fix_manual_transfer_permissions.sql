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
      OR NOT public.has_org_permission(auth.uid(), v_order.organization_id, 'pos', 'approve')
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

  IF NOT FOUND OR v_order.payment_method IS DISTINCT FROM 'TRANSFER' THEN
    RAISE EXCEPTION 'BANK_TRANSFER_ORDER_NOT_PENDING';
  END IF;

  IF NOT public.has_org_permission(auth.uid(), v_order.organization_id, 'pos', 'approve') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF v_order.status = 'PAID'
    AND EXISTS (
      SELECT 1
      FROM public.manual_bank_transfer_confirmations
      WHERE order_id = _order_id
        AND organization_id = v_order.organization_id
    ) THEN
    RETURN v_order;
  END IF;

  IF v_order.status IS DISTINCT FROM 'PENDING' THEN
    RAISE EXCEPTION 'BANK_TRANSFER_ORDER_NOT_PENDING';
  END IF;

  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_completed
  FROM public.checkout_order_internal(_order_id, 'TRANSFER');

  INSERT INTO public.manual_bank_transfer_confirmations
    (organization_id, order_id, confirmed_by)
  VALUES (v_order.organization_id, _order_id, auth.uid())
  ON CONFLICT (order_id) DO NOTHING;

  PERFORM public.post_order_financial_ledger_transaction(_order_id);

  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.post_order_financial_ledger_transaction(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_order_financial_ledger_transaction(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.confirm_manual_bank_transfer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_manual_bank_transfer(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
