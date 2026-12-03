CREATE OR REPLACE FUNCTION public.sync_offline_cash_sale(
  _order_id uuid,
  _organization_id uuid,
  _branch_name text,
  _created_at timestamptz,
  _customer_id uuid,
  _subtotal numeric,
  _tax numeric,
  _discount numeric,
  _total numeric,
  _items jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_item jsonb;
  v_product public.products%ROWTYPE;
  v_product_id uuid;
  v_quantity integer;
  v_unit_price numeric;
  v_expected_subtotal numeric := 0;
  v_expected_total numeric;
  v_item_count integer;
  v_existing_count integer;
  v_stock integer;
  v_order_exists boolean := false;
BEGIN
  IF auth.uid() IS NULL
    OR NOT public.has_org_role(
      auth.uid(),
      _organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role, 'cashier'::public.app_role, 'staff'::public.app_role]
    )
  THEN
    RAISE EXCEPTION 'Not authorized to synchronize an offline sale for this organization';
  END IF;

  IF _order_id IS NULL
    OR _organization_id IS NULL
    OR NULLIF(btrim(_branch_name), '') IS NULL
    OR lower(btrim(_branch_name)) IN ('__all__', 'global', 'global (all branches)')
    OR _created_at IS NULL
    OR _created_at > now() + interval '5 minutes'
    OR _items IS NULL
    OR jsonb_typeof(_items) <> 'array'
    OR jsonb_array_length(_items) = 0
  THEN
    RAISE EXCEPTION 'Offline cash sale details are incomplete or invalid';
  END IF;

  SELECT count(*) INTO v_item_count FROM jsonb_array_elements(_items);
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_items) AS item
    GROUP BY (item->>'product_id')::uuid
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Offline sale contains duplicate product lines';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;
  v_order_exists := FOUND;

  IF v_order_exists AND (
    v_order.organization_id <> _organization_id
    OR v_order.branch_name <> _branch_name
    OR v_order.customer_id IS DISTINCT FROM _customer_id
    OR v_order.subtotal <> _subtotal
    OR v_order.tax <> _tax
    OR v_order.discount <> _discount
    OR v_order.total_amount <> _total
    OR upper(COALESCE(v_order.payment_method, '')) <> 'CASH'
    OR v_order.is_parked
    OR v_order.status NOT IN ('PENDING', 'PAID')
  ) THEN
    RAISE EXCEPTION 'An order with this offline reference already exists with different details';
  END IF;

  IF v_order_exists AND v_order.status = 'PAID' THEN
    SELECT count(*) INTO v_existing_count
    FROM public.order_items
    WHERE order_id = _order_id
      AND organization_id = _organization_id;
    IF v_existing_count <> v_item_count OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(_items) AS item
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.order_items oi
        WHERE oi.order_id = _order_id
          AND oi.organization_id = _organization_id
          AND oi.product_id = (item->>'product_id')::uuid
          AND oi.quantity = (item->>'quantity')::integer
          AND oi.unit_price = (item->>'unit_price')::numeric
      )
    ) THEN
      RAISE EXCEPTION 'A paid order with this offline reference has different items';
    END IF;
    RETURN _order_id;
  END IF;

  IF EXISTS (SELECT 1 FROM public.branches WHERE organization_id = _organization_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.branches
      WHERE organization_id = _organization_id
        AND name = _branch_name
        AND is_active
    )
  THEN
    RAISE EXCEPTION 'The sale branch no longer exists or is inactive';
  END IF;

  IF _customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.customers
    WHERE id = _customer_id AND organization_id = _organization_id
  )
  THEN
    RAISE EXCEPTION 'The customer no longer belongs to this organization';
  END IF;

  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(_items)
    ORDER BY (value->>'product_id')::uuid
  LOOP
    BEGIN
      v_product_id := (v_item->>'product_id')::uuid;
      v_quantity := (v_item->>'quantity')::integer;
      v_unit_price := (v_item->>'unit_price')::numeric;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Offline sale contains an invalid product line';
    END;

    IF v_quantity <= 0 OR v_unit_price < 0 OR v_unit_price <> round(v_unit_price, 2) THEN
      RAISE EXCEPTION 'Offline sale contains an invalid quantity or price';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = v_product_id
      AND organization_id = _organization_id
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A product in the offline sale no longer exists';
    END IF;
    IF v_product.base_price <> v_unit_price THEN
      RAISE EXCEPTION 'Product price changed while this sale was offline: %', v_product.sku;
    END IF;
    v_expected_subtotal := v_expected_subtotal + (v_quantity * v_unit_price);

    SELECT current_stock INTO v_stock
    FROM public.inventory
    WHERE product_id = v_product_id
      AND organization_id = _organization_id
      AND branch_name = _branch_name
    FOR UPDATE;
    IF NOT FOUND OR v_stock < v_quantity THEN
      RAISE EXCEPTION 'Insufficient stock to synchronize offline sale for product %', v_product.sku;
    END IF;
  END LOOP;

  v_expected_subtotal := round(v_expected_subtotal, 2);
  v_expected_total := round(_subtotal + _tax - _discount, 2);
  IF _subtotal <> v_expected_subtotal
    OR _tax < 0
    OR _discount < 0
    OR _discount > _subtotal + _tax
    OR _total <> v_expected_total
  THEN
    RAISE EXCEPTION 'Offline sale totals do not match its product lines';
  END IF;

  IF v_order_exists THEN
    SELECT count(*) INTO v_existing_count
    FROM public.order_items
    WHERE order_id = _order_id
      AND organization_id = _organization_id;
    IF v_existing_count <> 0 AND (v_existing_count <> v_item_count OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements(_items) AS item
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.order_items oi
        WHERE oi.order_id = _order_id
          AND oi.organization_id = _organization_id
          AND oi.product_id = (item->>'product_id')::uuid
          AND oi.quantity = (item->>'quantity')::integer
          AND oi.unit_price = (item->>'unit_price')::numeric
      )
    )) THEN
      RAISE EXCEPTION 'An order with this offline reference already exists with different items';
    END IF;

    IF v_existing_count = 0 THEN
      INSERT INTO public.order_items (
        order_id, product_id, quantity, unit_price, subtotal, organization_id
      )
      SELECT
        _order_id,
        (item->>'product_id')::uuid,
        (item->>'quantity')::integer,
        (item->>'unit_price')::numeric,
        (item->>'quantity')::integer * (item->>'unit_price')::numeric,
        _organization_id
      FROM jsonb_array_elements(_items) AS item;
    END IF;
  ELSE
    INSERT INTO public.orders (
      id, organization_id, customer_id, subtotal, tax, discount,
      total_amount, status, payment_method, is_parked, branch_name, created_by, created_at
    ) VALUES (
      _order_id, _organization_id, _customer_id, _subtotal, _tax, _discount,
      _total, 'PENDING', 'CASH', false, _branch_name, auth.uid(), _created_at
    );

    INSERT INTO public.order_items (
      order_id, product_id, quantity, unit_price, subtotal, organization_id
    )
    SELECT
      _order_id,
      (item->>'product_id')::uuid,
      (item->>'quantity')::integer,
      (item->>'unit_price')::numeric,
      (item->>'quantity')::integer * (item->>'unit_price')::numeric,
      _organization_id
    FROM jsonb_array_elements(_items) AS item;
  END IF;

  PERFORM public.checkout_order(_order_id, 'CASH');
  RETURN _order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_offline_cash_sale(uuid, uuid, text, timestamptz, uuid, numeric, numeric, numeric, numeric, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_cash_sale(uuid, uuid, text, timestamptz, uuid, numeric, numeric, numeric, numeric, jsonb) TO authenticated;
