CREATE TABLE public.product_merge_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merge_id uuid NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  survivor_product_id uuid NOT NULL,
  merged_product_id uuid NOT NULL,
  merged_product_snapshot jsonb NOT NULL,
  merged_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX product_merge_history_org_created_idx
  ON public.product_merge_history (organization_id, created_at DESC);

ALTER TABLE public.product_merge_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.product_merge_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.product_merge_history TO authenticated;

CREATE POLICY product_merge_history_manager_read
  ON public.product_merge_history
  FOR SELECT TO authenticated
  USING (
    public.has_org_role(
      auth.uid(),
      organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
  );

COMMENT ON TABLE public.product_merge_history IS
  'Snapshots of duplicate product records removed by an organization-authorized merge.';

CREATE OR REPLACE FUNCTION public.merge_duplicate_products(_organization_id uuid)
RETURNS TABLE (
  merged_groups integer,
  merged_products integer,
  moved_order_items integer,
  moved_stock_movements integer,
  moved_price_history integer,
  merged_product_ids uuid[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group record;
  v_branch record;
  v_duplicate_product public.products%ROWTYPE;
  v_product_ids uuid[];
  v_duplicate_ids uuid[];
  v_duplicate_id uuid;
  v_survivor_id uuid;
  v_merge_id uuid := gen_random_uuid();
  v_row_count integer;
  v_merged_groups integer := 0;
  v_merged_products integer := 0;
  v_moved_order_items integer := 0;
  v_moved_stock_movements integer := 0;
  v_moved_price_history integer := 0;
  v_merged_product_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  IF _organization_id IS NULL
    OR auth.uid() IS NULL
    OR NOT public.has_org_role(
      auth.uid(),
      _organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
  THEN
    RAISE EXCEPTION 'Only organization owners and managers can merge duplicate products';
  END IF;

  PERFORM p.id
  FROM public.products p
  WHERE p.organization_id = _organization_id
  ORDER BY p.id
  FOR UPDATE;

  FOR v_group IN
    SELECT array_agg(p.id ORDER BY p.created_at ASC, p.id ASC) AS product_ids
    FROM public.products p
    WHERE p.organization_id = _organization_id
    GROUP BY
      lower(btrim(p.name)),
      lower(btrim(COALESCE(p.variation, ''))),
      p.base_price,
      p.cost_price
    HAVING count(*) > 1
  LOOP
    v_product_ids := v_group.product_ids;
    v_survivor_id := v_product_ids[1];
    v_duplicate_ids := v_product_ids[2:cardinality(v_product_ids)];

    FOREACH v_duplicate_id IN ARRAY v_duplicate_ids
    LOOP
      SELECT p.* INTO v_duplicate_product
      FROM public.products p
      WHERE p.id = v_duplicate_id
        AND p.organization_id = _organization_id;

      INSERT INTO public.product_merge_history (
        merge_id,
        organization_id,
        survivor_product_id,
        merged_product_id,
        merged_product_snapshot,
        merged_by
      ) VALUES (
        v_merge_id,
        _organization_id,
        v_survivor_id,
        v_duplicate_id,
        to_jsonb(v_duplicate_product),
        auth.uid()
      );
    END LOOP;

    FOR v_branch IN
      SELECT
        i.branch_name,
        sum(i.current_stock)::integer AS current_stock,
        max(i.reorder_point)::integer AS reorder_point
      FROM public.inventory i
      WHERE i.organization_id = _organization_id
        AND i.product_id = ANY(v_product_ids)
      GROUP BY i.branch_name
    LOOP
      INSERT INTO public.inventory (
        product_id,
        organization_id,
        branch_name,
        current_stock,
        reorder_point
      ) VALUES (
        v_survivor_id,
        _organization_id,
        v_branch.branch_name,
        v_branch.current_stock,
        v_branch.reorder_point
      )
      ON CONFLICT (product_id, branch_name)
      DO UPDATE SET
        current_stock = EXCLUDED.current_stock,
        reorder_point = GREATEST(inventory.reorder_point, EXCLUDED.reorder_point),
        updated_at = now();
    END LOOP;

    DELETE FROM public.inventory i
    WHERE i.organization_id = _organization_id
      AND i.product_id = ANY(v_duplicate_ids);

    UPDATE public.order_items oi
    SET product_id = v_survivor_id
    WHERE oi.organization_id = _organization_id
      AND oi.product_id = ANY(v_duplicate_ids);
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_moved_order_items := v_moved_order_items + v_row_count;

    UPDATE public.stock_movements sm
    SET product_id = v_survivor_id
    WHERE sm.organization_id = _organization_id
      AND sm.product_id = ANY(v_duplicate_ids);
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_moved_stock_movements := v_moved_stock_movements + v_row_count;

    UPDATE public.price_history ph
    SET product_id = v_survivor_id
    WHERE ph.organization_id = _organization_id
      AND ph.product_id = ANY(v_duplicate_ids);
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_moved_price_history := v_moved_price_history + v_row_count;

    DELETE FROM public.products p
    WHERE p.organization_id = _organization_id
      AND p.id = ANY(v_duplicate_ids);
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_merged_products := v_merged_products + v_row_count;
    v_merged_product_ids := v_merged_product_ids || v_duplicate_ids;
    v_merged_groups := v_merged_groups + 1;
  END LOOP;

  RETURN QUERY SELECT
    v_merged_groups,
    v_merged_products,
    v_moved_order_items,
    v_moved_stock_movements,
    v_moved_price_history,
    v_merged_product_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_duplicate_products(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_duplicate_products(uuid) TO authenticated;
