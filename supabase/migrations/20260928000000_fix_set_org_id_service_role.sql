-- Fix organization auto-fill for service-role inserts and default-org fallback.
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
    IF auth.uid() IS NOT NULL THEN
      v_org := public.current_user_org();
    END IF;

    IF v_org IS NULL THEN
      SELECT id INTO v_org
      FROM public.organizations
      ORDER BY created_at ASC
      LIMIT 1;
    END IF;

    IF v_org IS NULL THEN
      RAISE EXCEPTION 'No organization for current user';
    END IF;

    NEW.organization_id := v_org;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_org_id_from_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_org_id_from_user() TO service_role;
