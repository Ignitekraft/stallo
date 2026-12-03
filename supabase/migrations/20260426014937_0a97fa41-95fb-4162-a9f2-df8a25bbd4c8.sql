
-- Add DEBT to order_status enum
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'DEBT';

-- customer_debts table
CREATE TABLE IF NOT EXISTS public.customer_debts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  total_debt numeric NOT NULL DEFAULT 0,
  amount_paid numeric NOT NULL DEFAULT 0,
  remaining_balance numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'OPEN',
  due_date date,
  notes text,
  branch_name text NOT NULL DEFAULT 'Main',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.customer_debts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "auth read debts" ON public.customer_debts FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write debts" ON public.customer_debts FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update debts" ON public.customer_debts FOR UPDATE TO authenticated USING (true);

CREATE TRIGGER set_debts_updated_at BEFORE UPDATE ON public.customer_debts
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_debts_customer ON public.customer_debts(customer_id);
CREATE INDEX idx_debts_status ON public.customer_debts(status);

-- debt_payments table
CREATE TABLE IF NOT EXISTS public.debt_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  debt_id uuid NOT NULL REFERENCES public.customer_debts(id) ON DELETE CASCADE,
  amount numeric NOT NULL,
  payment_method text NOT NULL DEFAULT 'CASH',
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.debt_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "auth read debt_payments" ON public.debt_payments FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write debt_payments" ON public.debt_payments FOR INSERT TO authenticated WITH CHECK (true);

CREATE INDEX idx_debt_payments_debt ON public.debt_payments(debt_id);

-- RPC: create debt record for an order (called after credit checkout)
CREATE OR REPLACE FUNCTION public.create_debt_for_order(
  _order_id uuid,
  _due_date date DEFAULT NULL,
  _notes text DEFAULT NULL
) RETURNS public.customer_debts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_debt public.customer_debts;
  v_uid uuid := auth.uid();
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = _order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.customer_id IS NULL THEN RAISE EXCEPTION 'Credit sales require a customer'; END IF;

  INSERT INTO public.customer_debts (customer_id, order_id, total_debt, remaining_balance, due_date, notes, branch_name, created_by)
  VALUES (v_order.customer_id, _order_id, v_order.total_amount, v_order.total_amount, _due_date, _notes, v_order.branch_name, v_uid)
  RETURNING * INTO v_debt;

  RETURN v_debt;
END;
$$;

-- RPC: record a payment against a debt
CREATE OR REPLACE FUNCTION public.record_debt_payment(
  _debt_id uuid,
  _amount numeric,
  _payment_method text DEFAULT 'CASH',
  _notes text DEFAULT NULL
) RETURNS public.customer_debts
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
  SELECT * INTO v_debt FROM public.customer_debts WHERE id = _debt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Debt not found'; END IF;
  IF _amount <= 0 THEN RAISE EXCEPTION 'Amount must be positive'; END IF;
  IF _amount > v_debt.remaining_balance THEN RAISE EXCEPTION 'Amount exceeds remaining balance'; END IF;

  v_new_paid := v_debt.amount_paid + _amount;
  v_new_remaining := v_debt.total_debt - v_new_paid;
  v_new_status := CASE WHEN v_new_remaining <= 0 THEN 'PAID' WHEN v_new_paid > 0 THEN 'PARTIAL' ELSE 'OPEN' END;

  INSERT INTO public.debt_payments (debt_id, amount, payment_method, notes, created_by)
  VALUES (_debt_id, _amount, _payment_method, _notes, v_uid);

  UPDATE public.customer_debts
    SET amount_paid = v_new_paid,
        remaining_balance = v_new_remaining,
        status = v_new_status
    WHERE id = _debt_id
    RETURNING * INTO v_debt;

  -- Update customer balance and ledger (CREDIT reduces debt)
  SELECT COALESCE(balance,0) + _amount INTO v_customer_balance FROM public.customers WHERE id = v_debt.customer_id FOR UPDATE;
  UPDATE public.customers SET balance = v_customer_balance WHERE id = v_debt.customer_id;
  INSERT INTO public.customer_ledger (customer_id, transaction_type, amount, balance_after, description, reference_id)
  VALUES (v_debt.customer_id, 'CREDIT', _amount, v_customer_balance, 'Debt payment ' || _debt_id, v_debt.order_id);

  RETURN v_debt;
END;
$$;
