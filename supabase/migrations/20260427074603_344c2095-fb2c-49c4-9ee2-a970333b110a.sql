-- Extend customers with WhatsApp, lifetime spend, and last visit
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS phone_whatsapp text,
  ADD COLUMN IF NOT EXISTS total_spent numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_visit timestamptz;

CREATE INDEX IF NOT EXISTS idx_customers_phone_whatsapp ON public.customers(phone_whatsapp);
CREATE INDEX IF NOT EXISTS idx_customers_email ON public.customers(email);
CREATE INDEX IF NOT EXISTS idx_customers_name ON public.customers(name);

-- Update checkout_order to bump customer total_spent and last_visit on PAID/DEBT
CREATE OR REPLACE FUNCTION public.checkout_order(_order_id uuid, _payment_method text DEFAULT 'CASH'::text)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders;
  v_item RECORD;
  v_new_balance numeric;
  v_uid uuid := auth.uid();
  v_session uuid;
  v_unit_cost numeric;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order % not found', _order_id; END IF;
  IF v_order.status = 'PAID' THEN RAISE EXCEPTION 'Order already paid'; END IF;

  SELECT id INTO v_session FROM public.cash_sessions
   WHERE user_id = v_uid AND branch_name = v_order.branch_name AND status = 'OPEN'
   ORDER BY opened_at DESC LIMIT 1;

  FOR v_item IN SELECT product_id, quantity FROM public.order_items WHERE order_id = _order_id LOOP
    SELECT cost_price INTO v_unit_cost FROM public.products WHERE id = v_item.product_id;
    INSERT INTO public.stock_movements (product_id, type, quantity, reason, reference_id, branch_name, created_by, unit_cost)
    VALUES (v_item.product_id, 'OUT', v_item.quantity, 'Order checkout', _order_id::text, v_order.branch_name, v_uid, v_unit_cost);
  END LOOP;

  IF v_order.customer_id IS NOT NULL THEN
    SELECT COALESCE(balance,0) - v_order.total_amount INTO v_new_balance
      FROM public.customers WHERE id = v_order.customer_id FOR UPDATE;
    UPDATE public.customers
       SET balance = v_new_balance,
           total_spent = COALESCE(total_spent,0) + v_order.total_amount,
           last_visit = now()
     WHERE id = v_order.customer_id;
    INSERT INTO public.customer_ledger (customer_id, transaction_type, amount, balance_after, description, reference_id)
    VALUES (v_order.customer_id, 'DEBIT', v_order.total_amount, v_new_balance, 'Order ' || _order_id, _order_id);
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
$function$;