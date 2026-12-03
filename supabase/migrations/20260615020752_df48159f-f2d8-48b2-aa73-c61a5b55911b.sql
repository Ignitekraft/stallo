CREATE OR REPLACE FUNCTION public.delete_workspace_products()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_org uuid;
  v_deleted integer := 0;
BEGIN
  v_org := public.current_user_org();

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'No organization for current user';
  END IF;

  IF NOT public.has_org_role(auth.uid(), v_org, ARRAY['owner'::public.app_role, 'manager'::public.app_role]) THEN
    RAISE EXCEPTION 'Only owners and managers can delete all products';
  END IF;

  DELETE FROM public.products
  WHERE organization_id = v_org;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_workspace_products() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_workspace_products() TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_workspace_products() TO service_role;