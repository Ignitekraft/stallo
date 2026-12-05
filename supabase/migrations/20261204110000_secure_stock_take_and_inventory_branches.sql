CREATE OR REPLACE FUNCTION public.get_inventory_branches(_organization_id uuid)
RETURNS TABLE (branch_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR _organization_id IS NULL
     OR NOT COALESCE(public.has_table_permission(auth.uid(), _organization_id, 'inventory', 'SELECT'), false) THEN
    RAISE EXCEPTION 'Permission denied'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT branch.name
    FROM public.branches AS branch
    WHERE branch.organization_id = _organization_id
    ORDER BY branch.name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_inventory_branches(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_inventory_branches(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.perform_stock_take(
  _product_id uuid,
  _branch_name text,
  _physical_count integer,
  _reason text DEFAULT 'Stock take'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organization_id uuid;
  v_system integer := 0;
  v_variance bigint;
  v_uid uuid := auth.uid();
  v_reason text := COALESCE(NULLIF(BTRIM(_reason), ''), 'Stock take');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required'
      USING ERRCODE = '42501';
  END IF;
  IF _product_id IS NULL OR _branch_name IS NULL OR BTRIM(_branch_name) = '' THEN
    RAISE EXCEPTION 'A product and branch are required'
      USING ERRCODE = '22023';
  END IF;
  IF _physical_count IS NULL OR _physical_count < 0 THEN
    RAISE EXCEPTION 'Physical count must be zero or greater'
      USING ERRCODE = '22023';
  END IF;

  SELECT product.organization_id
    INTO v_organization_id
    FROM public.products AS product
   WHERE product.id = _product_id
   FOR KEY SHARE;

  IF v_organization_id IS NULL THEN
    RAISE EXCEPTION 'Product not found'
      USING ERRCODE = 'P0002';
  END IF;
  IF NOT COALESCE(public.has_org_permission(v_uid, v_organization_id, 'stock_take', 'create'), false) THEN
    RAISE EXCEPTION 'You do not have permission to apply stock takes'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.branches AS branch
     WHERE branch.organization_id = v_organization_id
       AND branch.name = _branch_name
  ) THEN
    RAISE EXCEPTION 'Branch not found for this organization'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.inventory (organization_id, product_id, branch_name, current_stock)
  VALUES (v_organization_id, _product_id, _branch_name, 0)
  ON CONFLICT (product_id, branch_name) DO NOTHING;

  SELECT COALESCE(inventory.current_stock, 0)
    INTO v_system
    FROM public.inventory AS inventory
   WHERE inventory.organization_id = v_organization_id
     AND inventory.product_id = _product_id
     AND inventory.branch_name = _branch_name
   FOR UPDATE;

  v_variance := _physical_count::bigint - v_system::bigint;
  IF v_variance < -2147483648 OR v_variance > 2147483647 THEN
    RAISE EXCEPTION 'Stock variance is outside the supported range'
      USING ERRCODE = '22003';
  END IF;
  IF v_variance <> 0 THEN
    INSERT INTO public.stock_movements (
      organization_id,
      product_id,
      type,
      quantity,
      reason,
      branch_name,
      created_by,
      reference_id
    )
    VALUES (
      v_organization_id,
      _product_id,
      'ADJUSTMENT',
      v_variance::integer,
      v_reason,
      _branch_name,
      v_uid,
      'STOCK_TAKE'
    );
  END IF;

  RETURN v_variance::integer;
END;
$$;

REVOKE ALL ON FUNCTION public.perform_stock_take(uuid, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.perform_stock_take(uuid, text, integer, text) TO authenticated;
