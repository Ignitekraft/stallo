CREATE OR REPLACE FUNCTION public.checkout_order(
  _order_id uuid,
  _payment_method text DEFAULT 'CASH'
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_item record;
  v_customer public.customers;
  v_uid uuid := auth.uid();
  v_session uuid;
  v_unit_cost numeric;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role' AND (
    v_uid IS NULL
    OR NOT public.has_org_role(
      v_uid,
      v_order.organization_id,
      ARRAY['owner', 'manager', 'cashier', 'staff']::public.app_role[]
    )
  ) THEN
    RAISE EXCEPTION 'Not authorized to check out this order';
  END IF;

  IF v_order.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Only pending orders can be checked out';
  END IF;
  IF upper(COALESCE(_payment_method, '')) = 'CREDIT' THEN
    RAISE EXCEPTION 'Credit orders must use the credit checkout flow';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items WHERE order_id = _order_id
  ) THEN
    RAISE EXCEPTION 'Cannot check out an order without items';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = _order_id
      AND (
        oi.organization_id IS DISTINCT FROM v_order.organization_id
        OR p.organization_id IS DISTINCT FROM v_order.organization_id
      )
  ) THEN
    RAISE EXCEPTION 'Order items must belong to the same organization as the order';
  END IF;

  IF v_order.customer_id IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = v_order.customer_id
      AND organization_id = v_order.organization_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Order customer must belong to the same organization';
    END IF;
  END IF;

  SELECT id INTO v_session
  FROM public.cash_sessions
  WHERE user_id = v_uid
    AND organization_id = v_order.organization_id
    AND branch_name = v_order.branch_name
    AND status = 'OPEN'
  ORDER BY opened_at DESC
  LIMIT 1;

  FOR v_item IN
    SELECT product_id, quantity
    FROM public.order_items
    WHERE order_id = _order_id
  LOOP
    SELECT cost_price INTO v_unit_cost
    FROM public.products
    WHERE id = v_item.product_id
      AND organization_id = v_order.organization_id;

    INSERT INTO public.stock_movements (
      product_id, type, quantity, reason, reference_id, branch_name,
      created_by, unit_cost, organization_id
    ) VALUES (
      v_item.product_id, 'OUT', v_item.quantity, 'Order checkout',
      _order_id::text, v_order.branch_name, v_uid, v_unit_cost,
      v_order.organization_id
    );
  END LOOP;

  IF v_order.customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET balance = COALESCE(balance, 0) - v_order.total_amount,
        total_spent = COALESCE(total_spent, 0) + v_order.total_amount,
        last_visit = now()
    WHERE id = v_order.customer_id
      AND organization_id = v_order.organization_id;

    INSERT INTO public.customer_ledger (
      customer_id, transaction_type, amount, balance_after,
      description, reference_id, organization_id
    )
    SELECT
      c.id, 'DEBIT', v_order.total_amount, c.balance,
      'Order ' || _order_id, _order_id, v_order.organization_id
    FROM public.customers c
    WHERE c.id = v_order.customer_id
      AND c.organization_id = v_order.organization_id;
  END IF;

  UPDATE public.orders
  SET status = 'PAID',
      payment_method = COALESCE(_payment_method, payment_method),
      cash_session_id = v_session,
      is_parked = false
  WHERE id = _order_id
  RETURNING * INTO v_order;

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
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_debt public.customer_debts;
  v_item record;
  v_unit_cost numeric;
  v_uid uuid := auth.uid();
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF v_uid IS NULL OR NOT public.has_org_role(
    v_uid,
    v_order.organization_id,
    ARRAY['owner', 'manager', 'cashier', 'staff']::public.app_role[]
  ) THEN
    RAISE EXCEPTION 'Not authorized to complete this credit order';
  END IF;
  IF v_order.status <> 'PENDING'
    OR upper(COALESCE(v_order.payment_method, '')) <> 'CREDIT' THEN
    RAISE EXCEPTION 'Only pending credit orders can be completed';
  END IF;
  IF v_order.customer_id IS NULL THEN
    RAISE EXCEPTION 'Credit sales require a customer';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.customers
    WHERE id = v_order.customer_id
      AND organization_id = v_order.organization_id
  ) THEN
    RAISE EXCEPTION 'Order customer must belong to the same organization';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.order_items WHERE order_id = _order_id
  ) THEN
    RAISE EXCEPTION 'Cannot complete a credit order without items';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    LEFT JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = _order_id
      AND (
        oi.organization_id IS DISTINCT FROM v_order.organization_id
        OR p.organization_id IS DISTINCT FROM v_order.organization_id
      )
  ) THEN
    RAISE EXCEPTION 'Order items must belong to the same organization as the order';
  END IF;

  FOR v_item IN
    SELECT product_id, quantity
    FROM public.order_items
    WHERE order_id = _order_id
  LOOP
    SELECT cost_price INTO v_unit_cost
    FROM public.products
    WHERE id = v_item.product_id
      AND organization_id = v_order.organization_id;

    INSERT INTO public.stock_movements (
      product_id, type, quantity, reason, reference_id, branch_name,
      created_by, unit_cost, organization_id
    ) VALUES (
      v_item.product_id, 'OUT', v_item.quantity, 'Credit sale',
      _order_id::text, v_order.branch_name, v_uid, v_unit_cost,
      v_order.organization_id
    );
  END LOOP;

  UPDATE public.orders
  SET status = 'DEBT',
      payment_method = 'CREDIT',
      is_parked = false
  WHERE id = _order_id;

  INSERT INTO public.customer_debts (
    customer_id, order_id, total_debt, remaining_balance, due_date,
    notes, branch_name, created_by, organization_id
  ) VALUES (
    v_order.customer_id, _order_id, v_order.total_amount,
    v_order.total_amount, _due_date, _notes, v_order.branch_name,
    v_uid, v_order.organization_id
  )
  RETURNING * INTO v_debt;

  RETURN v_debt;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_debt_payment(
  _debt_id uuid,
  _amount numeric,
  _payment_method text DEFAULT 'CASH',
  _notes text DEFAULT NULL
)
RETURNS public.customer_debts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debt public.customer_debts;
  v_new_paid numeric;
  v_new_remaining numeric;
  v_new_status text;
  v_uid uuid := auth.uid();
  v_customer_balance numeric;
BEGIN
  SELECT * INTO v_debt
  FROM public.customer_debts
  WHERE id = _debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt not found';
  END IF;
  IF v_uid IS NULL OR NOT public.has_org_role(
    v_uid,
    v_debt.organization_id,
    ARRAY['owner', 'manager', 'cashier', 'staff']::public.app_role[]
  ) THEN
    RAISE EXCEPTION 'Not authorized to record payment for this debt';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.customers
    WHERE id = v_debt.customer_id
      AND organization_id = v_debt.organization_id
  ) THEN
    RAISE EXCEPTION 'Debt customer must belong to the same organization';
  END IF;
  IF _amount IS NULL OR _amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;
  IF _amount > v_debt.remaining_balance THEN
    RAISE EXCEPTION 'Amount exceeds remaining balance';
  END IF;

  v_new_paid := v_debt.amount_paid + _amount;
  v_new_remaining := v_debt.total_debt - v_new_paid;
  v_new_status := CASE
    WHEN v_new_remaining <= 0 THEN 'PAID'
    WHEN v_new_paid > 0 THEN 'PARTIAL'
    ELSE 'OPEN'
  END;

  INSERT INTO public.debt_payments (
    debt_id, amount, payment_method, notes, created_by, organization_id
  ) VALUES (
    _debt_id, _amount, _payment_method, _notes, v_uid,
    v_debt.organization_id
  );

  UPDATE public.customer_debts
  SET amount_paid = v_new_paid,
      remaining_balance = v_new_remaining,
      status = v_new_status
  WHERE id = _debt_id
  RETURNING * INTO v_debt;

  UPDATE public.customers
  SET balance = COALESCE(balance, 0) + _amount
  WHERE id = v_debt.customer_id
    AND organization_id = v_debt.organization_id
  RETURNING balance INTO v_customer_balance;

  INSERT INTO public.customer_ledger (
    customer_id, transaction_type, amount, balance_after,
    description, reference_id, organization_id
  ) VALUES (
    v_debt.customer_id, 'CREDIT', _amount, v_customer_balance,
    'Debt payment ' || _debt_id, v_debt.order_id,
    v_debt.organization_id
  );

  RETURN v_debt;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.checkout_order(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_order(uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_debt_for_order(uuid, date, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.record_debt_payment(uuid, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_debt_payment(uuid, numeric, text, text) TO authenticated;
