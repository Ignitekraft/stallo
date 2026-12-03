
-- ============ BRANCHES ============
CREATE TABLE public.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  address text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read branches" ON public.branches FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write branches" ON public.branches FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update branches" ON public.branches FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete branches" ON public.branches FOR DELETE TO authenticated USING (true);
CREATE TRIGGER trg_branches_updated BEFORE UPDATE ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed default Main branch from any existing branch_name references
INSERT INTO public.branches (name) VALUES ('Main') ON CONFLICT DO NOTHING;

-- ============ PRODUCT COST + PRICE HISTORY ============
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price numeric NOT NULL DEFAULT 0;

CREATE TABLE public.price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  old_price numeric NOT NULL,
  new_price numeric NOT NULL,
  old_cost numeric,
  new_cost numeric,
  reason text,
  changed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.price_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read price_history" ON public.price_history FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write price_history" ON public.price_history FOR INSERT TO authenticated WITH CHECK (true);
CREATE INDEX idx_price_history_product ON public.price_history(product_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.log_price_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.base_price IS DISTINCT FROM OLD.base_price OR NEW.cost_price IS DISTINCT FROM OLD.cost_price) THEN
    INSERT INTO public.price_history (product_id, old_price, new_price, old_cost, new_cost, changed_by)
    VALUES (NEW.id, OLD.base_price, NEW.base_price, OLD.cost_price, NEW.cost_price, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_products_price_history AFTER UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.log_price_change();

-- ============ STOCK MOVEMENT COST ============
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS unit_cost numeric;

-- ============ CASH SESSIONS ============
CREATE TABLE public.cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  branch_name text NOT NULL DEFAULT 'Main',
  opening_balance numeric NOT NULL DEFAULT 0,
  closing_balance numeric,
  expected_cash numeric,
  variance numeric,
  notes text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  status text NOT NULL DEFAULT 'OPEN' -- OPEN | CLOSED
);
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read cash_sessions" ON public.cash_sessions FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write cash_sessions" ON public.cash_sessions FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update cash_sessions" ON public.cash_sessions FOR UPDATE TO authenticated USING (true);
CREATE INDEX idx_cash_sessions_user_open ON public.cash_sessions(user_id, status);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cash_session_id uuid REFERENCES public.cash_sessions(id);

-- ============ checkout_order: attach active session ============
CREATE OR REPLACE FUNCTION public.checkout_order(_order_id uuid, _payment_method text DEFAULT 'CASH')
RETURNS public.orders LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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

  -- find an active cash session for this user+branch (cash payments)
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
    UPDATE public.customers SET balance = v_new_balance WHERE id = v_order.customer_id;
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
$$;

-- ============ CASH SESSION RPCs ============
CREATE OR REPLACE FUNCTION public.open_cash_session(_branch_name text, _opening_balance numeric)
RETURNS public.cash_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_session public.cash_sessions;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Auth required'; END IF;
  -- close any stale open sessions for the user+branch
  IF EXISTS (SELECT 1 FROM public.cash_sessions WHERE user_id = v_uid AND branch_name = _branch_name AND status='OPEN') THEN
    RAISE EXCEPTION 'You already have an open session for this branch';
  END IF;
  INSERT INTO public.cash_sessions (user_id, branch_name, opening_balance)
  VALUES (v_uid, _branch_name, COALESCE(_opening_balance,0))
  RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_cash_session(_session_id uuid, _counted_cash numeric, _notes text DEFAULT NULL)
RETURNS public.cash_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_session public.cash_sessions;
  v_cash_sales numeric;
  v_expected numeric;
BEGIN
  SELECT * INTO v_session FROM public.cash_sessions WHERE id = _session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Session not found'; END IF;
  IF v_session.status = 'CLOSED' THEN RAISE EXCEPTION 'Session already closed'; END IF;

  SELECT COALESCE(SUM(total_amount),0) INTO v_cash_sales
    FROM public.orders
    WHERE cash_session_id = _session_id AND payment_method = 'CASH' AND status='PAID';

  v_expected := v_session.opening_balance + v_cash_sales;

  UPDATE public.cash_sessions
    SET closing_balance = _counted_cash,
        expected_cash = v_expected,
        variance = _counted_cash - v_expected,
        notes = _notes,
        status = 'CLOSED',
        closed_at = now()
    WHERE id = _session_id
    RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

-- ============ STOCK TAKE ============
CREATE OR REPLACE FUNCTION public.perform_stock_take(_product_id uuid, _branch_name text, _physical_count integer, _reason text DEFAULT 'Stock take')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_system integer := 0;
  v_variance integer;
  v_uid uuid := auth.uid();
BEGIN
  SELECT COALESCE(current_stock,0) INTO v_system
    FROM public.inventory WHERE product_id = _product_id AND branch_name = _branch_name;
  v_variance := _physical_count - v_system;
  IF v_variance <> 0 THEN
    INSERT INTO public.stock_movements (product_id, type, quantity, reason, branch_name, created_by, reference_id)
    VALUES (_product_id, 'ADJUSTMENT', v_variance, _reason, _branch_name, v_uid, 'STOCK_TAKE');
  END IF;
  RETURN v_variance;
END;
$$;

-- ============ ANALYTICAL VIEWS ============
CREATE OR REPLACE VIEW public.daily_summary AS
SELECT
  date_trunc('day', o.created_at)::date AS day,
  o.branch_name,
  COALESCE(o.payment_method,'UNKNOWN') AS payment_method,
  COUNT(*) AS order_count,
  SUM(o.total_amount) AS total_sales,
  SUM(o.tax) AS total_tax,
  SUM(o.discount) AS total_discount,
  SUM(o.subtotal) AS total_subtotal,
  COALESCE(SUM(items.cogs),0) AS total_cost,
  SUM(o.subtotal) - COALESCE(SUM(items.cogs),0) AS gross_profit
FROM public.orders o
LEFT JOIN (
  SELECT oi.order_id, SUM(oi.quantity * COALESCE(p.cost_price,0)) AS cogs
  FROM public.order_items oi JOIN public.products p ON p.id = oi.product_id
  GROUP BY oi.order_id
) items ON items.order_id = o.id
WHERE o.status = 'PAID'
GROUP BY 1,2,3;

CREATE OR REPLACE VIEW public.low_stock_alerts AS
SELECT
  i.id AS inventory_id,
  i.product_id,
  p.sku,
  p.name,
  i.branch_name,
  i.current_stock,
  i.reorder_point,
  (i.reorder_point - i.current_stock) AS deficit
FROM public.inventory i
JOIN public.products p ON p.id = i.product_id
WHERE i.current_stock <= i.reorder_point;

CREATE OR REPLACE VIEW public.product_velocity AS
SELECT
  p.id AS product_id,
  p.sku,
  p.name,
  p.category,
  p.base_price,
  p.cost_price,
  CASE WHEN p.base_price > 0 THEN ((p.base_price - p.cost_price)/p.base_price)*100 ELSE 0 END AS margin_pct,
  COALESCE(sold.units_30d,0) AS units_sold_30d,
  COALESCE(sold.revenue_30d,0) AS revenue_30d,
  COALESCE(sold.revenue_30d,0) - COALESCE(sold.units_30d,0)*p.cost_price AS profit_30d,
  last_mv.last_movement_at,
  CASE WHEN last_mv.last_movement_at IS NULL THEN NULL
       ELSE EXTRACT(DAY FROM now() - last_mv.last_movement_at)::int END AS days_since_movement,
  COALESCE(stock.total_stock,0) AS total_stock
FROM public.products p
LEFT JOIN (
  SELECT oi.product_id,
         SUM(oi.quantity) AS units_30d,
         SUM(oi.subtotal) AS revenue_30d
  FROM public.order_items oi
  JOIN public.orders o ON o.id = oi.order_id
  WHERE o.status='PAID' AND o.created_at >= now() - interval '30 days'
  GROUP BY oi.product_id
) sold ON sold.product_id = p.id
LEFT JOIN (
  SELECT product_id, MAX(created_at) AS last_movement_at
  FROM public.stock_movements GROUP BY product_id
) last_mv ON last_mv.product_id = p.id
LEFT JOIN (
  SELECT product_id, SUM(current_stock) AS total_stock FROM public.inventory GROUP BY product_id
) stock ON stock.product_id = p.id;
