-- ============ ENUMS ============
CREATE TYPE public.order_status AS ENUM ('PENDING','PAID','PROCESSING','SHIPPED','DELIVERED','CANCELLED');
CREATE TYPE public.ledger_tx_type AS ENUM ('CREDIT','DEBIT');

-- ============ CUSTOMERS ============
CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text,
  phone text,
  balance numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read customers" ON public.customers FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write customers" ON public.customers FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update customers" ON public.customers FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete customers" ON public.customers FOR DELETE TO authenticated USING (true);
CREATE TRIGGER trg_customers_updated BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============ ORDERS ============
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  subtotal numeric NOT NULL DEFAULT 0,
  tax numeric NOT NULL DEFAULT 0,
  discount numeric NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  status public.order_status NOT NULL DEFAULT 'PENDING',
  payment_method text,
  reference_id text UNIQUE,
  is_parked boolean NOT NULL DEFAULT false,
  branch_name text NOT NULL DEFAULT 'Main',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_status ON public.orders(status);
CREATE INDEX idx_orders_customer ON public.orders(customer_id);
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read orders" ON public.orders FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write orders" ON public.orders FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update orders" ON public.orders FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete orders" ON public.orders FOR DELETE TO authenticated USING (true);
CREATE TRIGGER trg_orders_updated BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_orders_created_by BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_created_by();

-- ============ ORDER ITEMS ============
CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric NOT NULL DEFAULT 0,
  subtotal numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_items_order ON public.order_items(order_id);
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read order_items" ON public.order_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write order_items" ON public.order_items FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update order_items" ON public.order_items FOR UPDATE TO authenticated USING (true);
CREATE POLICY "auth delete order_items" ON public.order_items FOR DELETE TO authenticated USING (true);

-- ============ CUSTOMER LEDGER ============
CREATE TABLE public.customer_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  transaction_type public.ledger_tx_type NOT NULL,
  amount numeric NOT NULL,
  balance_after numeric NOT NULL,
  description text,
  reference_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_ledger_customer ON public.customer_ledger(customer_id);
ALTER TABLE public.customer_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read ledger" ON public.customer_ledger FOR SELECT TO authenticated USING (true);
CREATE POLICY "auth write ledger" ON public.customer_ledger FOR INSERT TO authenticated WITH CHECK (true);

-- ============ NOTIFICATIONS ============
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  title text NOT NULL,
  body text,
  type text NOT NULL DEFAULT 'INFO',
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user ON public.notifications(user_id, read);
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "auth read own notifications" ON public.notifications FOR SELECT TO authenticated
  USING (user_id IS NULL OR user_id = auth.uid());
CREATE POLICY "auth write notifications" ON public.notifications FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "auth update own notifications" ON public.notifications FOR UPDATE TO authenticated
  USING (user_id IS NULL OR user_id = auth.uid());

-- ============ ATOMIC CHECKOUT FUNCTION ============
CREATE OR REPLACE FUNCTION public.checkout_order(
  _order_id uuid,
  _payment_method text DEFAULT 'CASH'
) RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_item RECORD;
  v_new_balance numeric;
  v_uid uuid := auth.uid();
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', _order_id;
  END IF;
  IF v_order.status = 'PAID' THEN
    RAISE EXCEPTION 'Order already paid';
  END IF;

  -- Deduct stock for every line
  FOR v_item IN SELECT product_id, quantity FROM public.order_items WHERE order_id = _order_id LOOP
    INSERT INTO public.stock_movements (product_id, type, quantity, reason, reference_id, branch_name, created_by)
    VALUES (v_item.product_id, 'OUT', v_item.quantity, 'Order checkout', _order_id::text, v_order.branch_name, v_uid);
  END LOOP;

  -- Ledger entry + customer balance update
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
        is_parked = false
    WHERE id = _order_id
    RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

-- ============ STATUS-CHANGE NOTIFICATION TRIGGER ============
CREATE OR REPLACE FUNCTION public.notify_order_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_title text;
  v_body text;
BEGIN
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    v_title := CASE NEW.status
      WHEN 'PAID' THEN 'Order Paid'
      WHEN 'PROCESSING' THEN 'Order Processing'
      WHEN 'SHIPPED' THEN 'Order Shipped'
      WHEN 'DELIVERED' THEN 'Order Delivered'
      WHEN 'PENDING' THEN 'Order Pending'
      WHEN 'CANCELLED' THEN 'Order Cancelled'
      ELSE 'Order Update'
    END;
    v_body := 'Order ' || substr(NEW.id::text,1,8) || ' is now ' || NEW.status;

    INSERT INTO public.notifications (user_id, title, body, type, order_id)
    VALUES (NEW.created_by, v_title, v_body, NEW.status::text, NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_notify_order_status
AFTER INSERT OR UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.notify_order_status();

-- Make sure stock_movements trigger exists (was created in earlier migration as function only)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_apply_stock_movement') THEN
    CREATE TRIGGER trg_apply_stock_movement
    AFTER INSERT ON public.stock_movements
    FOR EACH ROW EXECUTE FUNCTION public.apply_stock_movement();
  END IF;
END $$;

-- Inventory needs unique (product_id, branch_name) for the upsert in apply_stock_movement
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'inventory_product_branch_unique'
  ) THEN
    ALTER TABLE public.inventory ADD CONSTRAINT inventory_product_branch_unique UNIQUE (product_id, branch_name);
  END IF;
END $$;