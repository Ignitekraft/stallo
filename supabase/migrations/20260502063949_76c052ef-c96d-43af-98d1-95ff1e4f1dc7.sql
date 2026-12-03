
-- =========================================================================
-- 1) HELPER: current user's organization
-- =========================================================================
CREATE OR REPLACE FUNCTION public.current_user_org()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT organization_id
  FROM public.organization_members
  WHERE user_id = auth.uid()
  ORDER BY created_at ASC
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.current_user_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_org() TO authenticated, service_role;

-- =========================================================================
-- 2) Trigger function to auto-fill organization_id on insert
-- =========================================================================
CREATE OR REPLACE FUNCTION public.set_org_id_from_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
BEGIN
  IF NEW.organization_id IS NULL THEN
    v_org := public.current_user_org();
    IF v_org IS NULL THEN
      RAISE EXCEPTION 'No organization for current user';
    END IF;
    NEW.organization_id := v_org;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_org_id_from_user() FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 3) Add organization_id to every business table + backfill + trigger
-- =========================================================================
DO $$
DECLARE
  v_default_org uuid;
  t text;
  tables text[] := ARRAY[
    'branches','products','inventory','stock_movements',
    'customers','customer_ledger','customer_debts','debt_payments',
    'orders','order_items','cash_sessions','price_history',
    'sync_logs','notifications'
  ];
BEGIN
  -- pick the only org as default for backfill (single-tenant today)
  SELECT id INTO v_default_org FROM public.organizations ORDER BY created_at LIMIT 1;

  IF v_default_org IS NULL THEN
    INSERT INTO public.organizations (name) VALUES ('TapKobo') RETURNING id INTO v_default_org;
  END IF;

  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS organization_id uuid', t);
    IF v_default_org IS NOT NULL THEN
      EXECUTE format('UPDATE public.%I SET organization_id = %L WHERE organization_id IS NULL', t, v_default_org);
    END IF;
  END LOOP;
END $$;

-- Make organization_id NOT NULL on all but order_items + notifications
-- (order_items inherits from orders; notifications can be system-wide with NULL user_id).
ALTER TABLE public.branches        ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.products        ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.inventory       ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.stock_movements ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.customers       ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.customer_ledger ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.customer_debts  ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.debt_payments   ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.orders          ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.cash_sessions   ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.price_history   ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE public.sync_logs       ALTER COLUMN organization_id SET NOT NULL;

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_branches_org        ON public.branches(organization_id);
CREATE INDEX IF NOT EXISTS idx_products_org        ON public.products(organization_id);
CREATE INDEX IF NOT EXISTS idx_inventory_org       ON public.inventory(organization_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_org ON public.stock_movements(organization_id);
CREATE INDEX IF NOT EXISTS idx_customers_org       ON public.customers(organization_id);
CREATE INDEX IF NOT EXISTS idx_customer_ledger_org ON public.customer_ledger(organization_id);
CREATE INDEX IF NOT EXISTS idx_customer_debts_org  ON public.customer_debts(organization_id);
CREATE INDEX IF NOT EXISTS idx_debt_payments_org   ON public.debt_payments(organization_id);
CREATE INDEX IF NOT EXISTS idx_orders_org          ON public.orders(organization_id);
CREATE INDEX IF NOT EXISTS idx_order_items_org     ON public.order_items(organization_id);
CREATE INDEX IF NOT EXISTS idx_cash_sessions_org   ON public.cash_sessions(organization_id);
CREATE INDEX IF NOT EXISTS idx_price_history_org   ON public.price_history(organization_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_org       ON public.sync_logs(organization_id);
CREATE INDEX IF NOT EXISTS idx_notifications_org   ON public.notifications(organization_id);

-- Auto-fill triggers (BEFORE INSERT)
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'branches','products','inventory','stock_movements',
    'customers','customer_ledger','customer_debts','debt_payments',
    'orders','cash_sessions','price_history','sync_logs','notifications'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_org_id_trg ON public.%I', t);
    EXECUTE format('CREATE TRIGGER set_org_id_trg BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_org_id_from_user()', t);
  END LOOP;
END $$;

-- order_items inherits from its parent order
CREATE OR REPLACE FUNCTION public.set_order_item_org()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.organization_id IS NULL THEN
    SELECT organization_id INTO NEW.organization_id FROM public.orders WHERE id = NEW.order_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.set_order_item_org() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS set_org_id_trg ON public.order_items;
CREATE TRIGGER set_order_item_org_trg BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.set_order_item_org();

-- order_items NOT NULL after backfill via trigger function (already backfilled above)
ALTER TABLE public.order_items ALTER COLUMN organization_id SET NOT NULL;

-- =========================================================================
-- 4) Drop all old "always true" policies and replace with org-scoped ones
-- =========================================================================
-- products
DROP POLICY IF EXISTS "auth read products"   ON public.products;
DROP POLICY IF EXISTS "auth write products"  ON public.products;
DROP POLICY IF EXISTS "auth update products" ON public.products;
DROP POLICY IF EXISTS "auth delete products" ON public.products;
CREATE POLICY "org read products"   ON public.products FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write products"  ON public.products FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update products" ON public.products FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org delete products" ON public.products FOR DELETE TO authenticated USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));

-- inventory
DROP POLICY IF EXISTS "auth read inventory"   ON public.inventory;
DROP POLICY IF EXISTS "auth write inventory"  ON public.inventory;
DROP POLICY IF EXISTS "auth update inventory" ON public.inventory;
DROP POLICY IF EXISTS "auth delete inventory" ON public.inventory;
CREATE POLICY "org read inventory"   ON public.inventory FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write inventory"  ON public.inventory FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update inventory" ON public.inventory FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org delete inventory" ON public.inventory FOR DELETE TO authenticated USING (is_org_member(auth.uid(), organization_id));

-- stock_movements
DROP POLICY IF EXISTS "auth read movements"  ON public.stock_movements;
DROP POLICY IF EXISTS "auth write movements" ON public.stock_movements;
CREATE POLICY "org read movements"  ON public.stock_movements FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write movements" ON public.stock_movements FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));

-- customers
DROP POLICY IF EXISTS "auth read customers"   ON public.customers;
DROP POLICY IF EXISTS "auth write customers"  ON public.customers;
DROP POLICY IF EXISTS "auth update customers" ON public.customers;
DROP POLICY IF EXISTS "auth delete customers" ON public.customers;
CREATE POLICY "org read customers"   ON public.customers FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write customers"  ON public.customers FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update customers" ON public.customers FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org delete customers" ON public.customers FOR DELETE TO authenticated USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));

-- customer_ledger
DROP POLICY IF EXISTS "auth read ledger"  ON public.customer_ledger;
DROP POLICY IF EXISTS "auth write ledger" ON public.customer_ledger;
CREATE POLICY "org read ledger"  ON public.customer_ledger FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write ledger" ON public.customer_ledger FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));

-- customer_debts
DROP POLICY IF EXISTS "auth read debts"   ON public.customer_debts;
DROP POLICY IF EXISTS "auth write debts"  ON public.customer_debts;
DROP POLICY IF EXISTS "auth update debts" ON public.customer_debts;
CREATE POLICY "org read debts"   ON public.customer_debts FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write debts"  ON public.customer_debts FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update debts" ON public.customer_debts FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));

-- debt_payments
DROP POLICY IF EXISTS "auth read debt_payments"  ON public.debt_payments;
DROP POLICY IF EXISTS "auth write debt_payments" ON public.debt_payments;
CREATE POLICY "org read debt_payments"  ON public.debt_payments FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write debt_payments" ON public.debt_payments FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));

-- orders
DROP POLICY IF EXISTS "auth read orders"   ON public.orders;
DROP POLICY IF EXISTS "auth write orders"  ON public.orders;
DROP POLICY IF EXISTS "auth update orders" ON public.orders;
DROP POLICY IF EXISTS "auth delete orders" ON public.orders;
CREATE POLICY "org read orders"   ON public.orders FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write orders"  ON public.orders FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update orders" ON public.orders FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org delete orders" ON public.orders FOR DELETE TO authenticated USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));

-- order_items
DROP POLICY IF EXISTS "auth read order_items"   ON public.order_items;
DROP POLICY IF EXISTS "auth write order_items"  ON public.order_items;
DROP POLICY IF EXISTS "auth update order_items" ON public.order_items;
DROP POLICY IF EXISTS "auth delete order_items" ON public.order_items;
CREATE POLICY "org read order_items"   ON public.order_items FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write order_items"  ON public.order_items FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update order_items" ON public.order_items FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org delete order_items" ON public.order_items FOR DELETE TO authenticated USING (is_org_member(auth.uid(), organization_id));

-- cash_sessions
DROP POLICY IF EXISTS "auth read cash_sessions"   ON public.cash_sessions;
DROP POLICY IF EXISTS "auth write cash_sessions"  ON public.cash_sessions;
DROP POLICY IF EXISTS "auth update cash_sessions" ON public.cash_sessions;
CREATE POLICY "org read cash_sessions"   ON public.cash_sessions FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write cash_sessions"  ON public.cash_sessions FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id) AND user_id = auth.uid());
CREATE POLICY "org update cash_sessions" ON public.cash_sessions FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));

-- price_history
DROP POLICY IF EXISTS "auth read price_history"  ON public.price_history;
DROP POLICY IF EXISTS "auth write price_history" ON public.price_history;
CREATE POLICY "org read price_history"  ON public.price_history FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write price_history" ON public.price_history FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));

-- branches
DROP POLICY IF EXISTS "auth read branches"   ON public.branches;
DROP POLICY IF EXISTS "auth write branches"  ON public.branches;
DROP POLICY IF EXISTS "auth update branches" ON public.branches;
DROP POLICY IF EXISTS "auth delete branches" ON public.branches;
CREATE POLICY "org read branches"   ON public.branches FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write branches"  ON public.branches FOR INSERT TO authenticated WITH CHECK (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));
CREATE POLICY "org update branches" ON public.branches FOR UPDATE TO authenticated USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));
CREATE POLICY "org delete branches" ON public.branches FOR DELETE TO authenticated USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));

-- sync_logs
DROP POLICY IF EXISTS "auth read sync"   ON public.sync_logs;
DROP POLICY IF EXISTS "auth write sync"  ON public.sync_logs;
DROP POLICY IF EXISTS "auth update sync" ON public.sync_logs;
CREATE POLICY "org read sync"   ON public.sync_logs FOR SELECT TO authenticated USING (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org write sync"  ON public.sync_logs FOR INSERT TO authenticated WITH CHECK (is_org_member(auth.uid(), organization_id));
CREATE POLICY "org update sync" ON public.sync_logs FOR UPDATE TO authenticated USING (is_org_member(auth.uid(), organization_id));

-- notifications: scope by org AND user
DROP POLICY IF EXISTS "auth read own notifications"   ON public.notifications;
DROP POLICY IF EXISTS "auth write notifications"      ON public.notifications;
DROP POLICY IF EXISTS "auth update own notifications" ON public.notifications;
CREATE POLICY "org read own notifications"
  ON public.notifications FOR SELECT TO authenticated
  USING (
    (organization_id IS NULL OR is_org_member(auth.uid(), organization_id))
    AND (user_id IS NULL OR user_id = auth.uid())
  );
-- Only allow inserting notifications targeted at yourself; system trigger uses SECURITY DEFINER and bypasses this
CREATE POLICY "self insert notifications"
  ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());
CREATE POLICY "org update own notifications"
  ON public.notifications FOR UPDATE TO authenticated
  USING (user_id = auth.uid());

-- =========================================================================
-- 5) Fix broken organization_members INSERT policy (privilege escalation)
-- =========================================================================
DROP POLICY IF EXISTS "owners/managers can add members" ON public.organization_members;
CREATE POLICY "members insert policy"
  ON public.organization_members FOR INSERT TO authenticated
  WITH CHECK (
    -- Owners/managers can add anyone to their own org
    has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[])
    OR
    -- A user can claim ownership only of an org that has zero members yet
    (
      user_id = auth.uid()
      AND role = 'owner'::app_role
      AND NOT EXISTS (
        SELECT 1 FROM public.organization_members m
        WHERE m.organization_id = organization_members.organization_id
      )
    )
  );

-- =========================================================================
-- 6) organization_settings: hide sensitive columns from staff
-- =========================================================================
-- We do this with a column-level approach via a view + revoke from staff path.
-- Postgres lacks per-column RLS, so the simplest solution is to revoke column
-- privileges and expose sensitive fields via a managers-only view.

REVOKE SELECT (vat_number, sender_email, sender_name, reply_to_email, sender_domain_verified)
  ON public.organization_settings FROM authenticated;

CREATE OR REPLACE VIEW public.organization_settings_sensitive
WITH (security_invoker = on)
AS
SELECT id, organization_id, vat_number, sender_email, sender_name, reply_to_email, sender_domain_verified
FROM public.organization_settings
WHERE has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]);

GRANT SELECT ON public.organization_settings_sensitive TO authenticated;

-- =========================================================================
-- 7) Per-organization API keys for webhook
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_api_keys_org ON public.api_keys(organization_id);

ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY "managers read api_keys" ON public.api_keys FOR SELECT TO authenticated
  USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));
CREATE POLICY "managers insert api_keys" ON public.api_keys FOR INSERT TO authenticated
  WITH CHECK (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));
CREATE POLICY "managers update api_keys" ON public.api_keys FOR UPDATE TO authenticated
  USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));
CREATE POLICY "managers delete api_keys" ON public.api_keys FOR DELETE TO authenticated
  USING (has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]));

-- Server-side resolver used by edge function via service_role
CREATE OR REPLACE FUNCTION public.resolve_org_by_api_key_hash(_hash text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT organization_id FROM public.api_keys
  WHERE key_hash = _hash AND revoked_at IS NULL
  LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.resolve_org_by_api_key_hash(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_org_by_api_key_hash(text) TO service_role;

-- =========================================================================
-- 8) Lock down internal SECURITY DEFINER helpers
-- =========================================================================
REVOKE EXECUTE ON FUNCTION public.is_org_member(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_org_role(uuid, uuid, app_role[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_user_orgs(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user_org() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.snapshot_order_item_product() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notify_order_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_stock_movement() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.log_price_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.set_created_by() FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 9) Storage: prevent listing of public buckets (objects still public by URL)
-- =========================================================================
DO $$
BEGIN
  -- Drop any existing broad SELECT policies for our public buckets
  EXECUTE 'DROP POLICY IF EXISTS "Public read product-images" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Public read receipts" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Public read branding" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Public can read product-images" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Public can read receipts" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Public can read branding" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Anyone can view product-images" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Anyone can view receipts" ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "Anyone can view branding" ON storage.objects';
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- Authenticated users can manage objects in these buckets
CREATE POLICY "auth manage product-images" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'product-images') WITH CHECK (bucket_id = 'product-images');
CREATE POLICY "auth manage receipts" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'receipts') WITH CHECK (bucket_id = 'receipts');
CREATE POLICY "auth manage branding" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'branding') WITH CHECK (bucket_id = 'branding');
-- Note: buckets remain `public = true`, so individual object URLs are still
-- fetchable, but anonymous LIST is now blocked because no anon SELECT policy exists.
