CREATE TABLE public.storefronts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE REFERENCES public.organizations(id) ON DELETE CASCADE,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$'),
  store_name text NOT NULL CHECK (length(btrim(store_name)) > 0),
  contact_whatsapp text,
  is_published boolean NOT NULL DEFAULT false,
  template_key text NOT NULL DEFAULT 'minimal'
    CHECK (template_key IN ('minimal', 'editorial', 'bold')),
  theme jsonb NOT NULL DEFAULT '{"primary":"#00FEE0","accent":"#E6FFF9","font":"modern"}'::jsonb
    CHECK (jsonb_typeof(theme) = 'object'),
  content jsonb NOT NULL DEFAULT '{"headline":"","description":"","announcement":"","about":""}'::jsonb
    CHECK (jsonb_typeof(content) = 'object'),
  checkout_modes text[] NOT NULL DEFAULT ARRAY['CARD', 'ORDER_REQUEST', 'CONTACT'],
  pickup_enabled boolean NOT NULL DEFAULT true,
  local_delivery_enabled boolean NOT NULL DEFAULT true,
  delivery_instructions text,
  inventory_branch text,
  custom_domain text UNIQUE,
  custom_domain_verified boolean NOT NULL DEFAULT false,
  custom_domain_verification_token text NOT NULL DEFAULT gen_random_uuid()::text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT storefront_checkout_modes_check
    CHECK (checkout_modes <@ ARRAY['CARD', 'ORDER_REQUEST', 'CONTACT']::text[])
);

CREATE TABLE public.storefront_order_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storefront_id uuid NOT NULL REFERENCES public.storefronts(id) ON DELETE CASCADE,
  order_id uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  checkout_mode text NOT NULL CHECK (checkout_mode IN ('CARD', 'ORDER_REQUEST')),
  fulfillment_method text NOT NULL CHECK (fulfillment_method IN ('PICKUP', 'LOCAL_DELIVERY')),
  delivery_address text,
  customer_note text,
  idempotency_key text NOT NULL,
  reserved_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (storefront_id, idempotency_key)
);

CREATE INDEX storefronts_published_slug_idx ON public.storefronts (slug) WHERE is_published;
CREATE INDEX storefronts_verified_domain_idx ON public.storefronts (custom_domain) WHERE custom_domain_verified;
CREATE INDEX storefront_order_details_store_idx ON public.storefront_order_details (storefront_id, created_at DESC);

ALTER TABLE public.storefronts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storefront_order_details ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.storefronts, public.storefront_order_details FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.storefronts TO authenticated;
GRANT SELECT ON public.storefront_order_details TO authenticated;

CREATE POLICY storefronts_manage_by_org_owner
  ON public.storefronts
  FOR ALL TO authenticated
  USING (
    public.has_org_role(
      auth.uid(),
      organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
  )
  WITH CHECK (
    public.has_org_role(
      auth.uid(),
      organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
  );

CREATE POLICY storefront_orders_read_by_org_owner
  ON public.storefront_order_details
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.storefronts s
      WHERE s.id = storefront_order_details.storefront_id
        AND public.has_org_role(
          auth.uid(),
          s.organization_id,
          ARRAY['owner'::public.app_role, 'manager'::public.app_role]
        )
    )
  );

CREATE OR REPLACE FUNCTION public.guard_storefront_domain_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.custom_domain IS NOT NULL THEN
    NEW.custom_domain := lower(btrim(NEW.custom_domain));
  END IF;

  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.custom_domain_verified := false;
      NEW.custom_domain_verification_token := gen_random_uuid()::text;
    ELSE
      IF NEW.custom_domain_verified IS DISTINCT FROM OLD.custom_domain_verified
        OR NEW.custom_domain_verification_token IS DISTINCT FROM OLD.custom_domain_verification_token THEN
        RAISE EXCEPTION 'Custom domain verification fields are managed by TapKobo';
      END IF;

      IF NEW.custom_domain IS DISTINCT FROM OLD.custom_domain THEN
        NEW.custom_domain_verified := false;
        NEW.custom_domain_verification_token := gen_random_uuid()::text;
      END IF;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER storefronts_guard_domain_fields
  BEFORE INSERT OR UPDATE ON public.storefronts
  FOR EACH ROW EXECUTE FUNCTION public.guard_storefront_domain_fields();

CREATE OR REPLACE FUNCTION public.create_storefront_order(
  _store_slug text,
  _customer_name text,
  _customer_email text,
  _customer_phone text,
  _checkout_mode text,
  _fulfillment_method text,
  _delivery_address text,
  _customer_note text,
  _idempotency_key text,
  _items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_store public.storefronts%ROWTYPE;
  v_existing public.storefront_order_details%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_customer_id uuid;
  v_branch text;
  v_item jsonb;
  v_product_id uuid;
  v_quantity integer;
  v_available integer;
  v_reserved integer;
  v_subtotal numeric(12, 2) := 0;
  v_reference text;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Storefront order creation is service-only';
  END IF;
  IF _customer_name IS NULL OR _customer_email IS NULL OR _idempotency_key IS NULL
    OR length(btrim(_customer_name)) NOT BETWEEN 1 AND 120
    OR length(btrim(_customer_email)) NOT BETWEEN 3 AND 254
    OR length(btrim(_idempotency_key)) NOT BETWEEN 16 AND 100 THEN
    RAISE EXCEPTION 'Invalid storefront order details';
  END IF;
  IF jsonb_typeof(_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid storefront order items';
  END IF;
  IF jsonb_array_length(_items) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION 'Invalid storefront order items';
  END IF;
  IF _checkout_mode NOT IN ('CARD', 'ORDER_REQUEST')
    OR _fulfillment_method NOT IN ('PICKUP', 'LOCAL_DELIVERY') THEN
    RAISE EXCEPTION 'Unsupported storefront checkout option';
  END IF;
  IF _checkout_mode IS NULL
    OR _fulfillment_method IS NULL
    OR (_fulfillment_method = 'LOCAL_DELIVERY' AND length(btrim(coalesce(_delivery_address, ''))) = 0) THEN
    RAISE EXCEPTION 'Missing storefront fulfilment details';
  END IF;

  SELECT * INTO v_store
  FROM public.storefronts
  WHERE slug = lower(btrim(_store_slug))
    AND is_published
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Storefront is not available';
  END IF;
  IF NOT (_checkout_mode = ANY(v_store.checkout_modes))
    OR (_fulfillment_method = 'PICKUP' AND NOT v_store.pickup_enabled)
    OR (_fulfillment_method = 'LOCAL_DELIVERY' AND NOT v_store.local_delivery_enabled) THEN
    RAISE EXCEPTION 'This store does not offer the selected checkout option';
  END IF;

  SELECT * INTO v_existing
  FROM public.storefront_order_details
  WHERE storefront_id = v_store.id
    AND idempotency_key = btrim(_idempotency_key);
  IF FOUND THEN
    SELECT * INTO v_order FROM public.orders WHERE id = v_existing.order_id;
    RETURN jsonb_build_object(
      'order_id', v_order.id,
      'reference_id', v_order.reference_id,
      'total_amount', v_order.total_amount,
      'existing', true
    );
  END IF;

  v_branch := COALESCE(
    v_store.inventory_branch,
    (SELECT name FROM public.branches WHERE organization_id = v_store.organization_id ORDER BY name LIMIT 1),
    'Main'
  );
  IF v_store.inventory_branch IS NULL THEN
    UPDATE public.storefronts SET inventory_branch = v_branch WHERE id = v_store.id;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::integer;
    IF v_quantity NOT BETWEEN 1 AND 20 OR v_product_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Invalid or duplicate storefront item';
    END IF;
    v_seen := array_append(v_seen, v_product_id);

    SELECT * INTO v_product
    FROM public.products
    WHERE id = v_product_id
      AND organization_id = v_store.organization_id
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer available';
    END IF;

    SELECT COALESCE(SUM(current_stock), 0)::integer INTO v_available
    FROM public.inventory
    WHERE organization_id = v_store.organization_id
      AND product_id = v_product_id
      AND branch_name = v_branch;

    SELECT COALESCE(SUM(oi.quantity), 0)::integer INTO v_reserved
    FROM public.order_items oi
    JOIN public.storefront_order_details sd ON sd.order_id = oi.order_id
    JOIN public.orders o ON o.id = oi.order_id
    WHERE sd.storefront_id = v_store.id
      AND oi.product_id = v_product_id
      AND o.status = 'PENDING'
      AND sd.reserved_until > now();

    IF v_quantity > v_available - v_reserved THEN
      RAISE EXCEPTION 'Insufficient stock for product %', v_product.name;
    END IF;
    v_subtotal := v_subtotal + (v_product.base_price * v_quantity);
  END LOOP;

  SELECT id INTO v_customer_id
  FROM public.customers
  WHERE organization_id = v_store.organization_id
    AND lower(email) = lower(btrim(_customer_email))
  ORDER BY created_at
  LIMIT 1
  FOR UPDATE;

  IF v_customer_id IS NULL THEN
    INSERT INTO public.customers (organization_id, name, email, phone)
    VALUES (v_store.organization_id, btrim(_customer_name), lower(btrim(_customer_email)), nullif(btrim(_customer_phone), ''))
    RETURNING id INTO v_customer_id;
  ELSE
    UPDATE public.customers
    SET name = btrim(_customer_name),
        phone = COALESCE(nullif(btrim(_customer_phone), ''), phone),
        updated_at = now()
    WHERE id = v_customer_id;
  END IF;

  v_reference := 'WEB-' || upper(substr(gen_random_uuid()::text, 1, 8));
  INSERT INTO public.orders (
    organization_id, customer_id, subtotal, tax, discount, total_amount,
    status, payment_method, reference_id, is_parked, branch_name,
    sales_channel, source_channel
  ) VALUES (
    v_store.organization_id, v_customer_id, v_subtotal, 0, 0, v_subtotal,
    'PENDING', 'ECOMMERCE', v_reference, false, v_branch,
    'ONLINE', 'ONLINE'
  )
  RETURNING * INTO v_order;

  FOR v_item IN SELECT value FROM jsonb_array_elements(_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::integer;
    SELECT base_price INTO v_product.base_price
    FROM public.products
    WHERE id = v_product_id
      AND organization_id = v_store.organization_id;
    INSERT INTO public.order_items (
      order_id, organization_id, product_id, quantity, unit_price, subtotal
    ) VALUES (
      v_order.id, v_store.organization_id, v_product_id, v_quantity,
      v_product.base_price, v_product.base_price * v_quantity
    );
  END LOOP;

  INSERT INTO public.storefront_order_details (
    storefront_id, order_id, checkout_mode, fulfillment_method,
    delivery_address, customer_note, idempotency_key, reserved_until
  ) VALUES (
    v_store.id, v_order.id, _checkout_mode, _fulfillment_method,
    nullif(btrim(_delivery_address), ''), nullif(btrim(_customer_note), ''),
    btrim(_idempotency_key), now() + interval '45 minutes'
  );

  RETURN jsonb_build_object(
    'order_id', v_order.id,
    'reference_id', v_order.reference_id,
    'total_amount', v_order.total_amount,
    'existing', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_storefront_order(
  text, text, text, text, text, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_storefront_order(
  text, text, text, text, text, text, text, text, text, jsonb
) TO service_role;
