ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'supervisor';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'operations_manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'sales_associate';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'inventory_manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'accountant';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'hr_manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'auditor';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'customer_support';

DO $$
DECLARE
  v_member record;
  v_area text;
  v_action text;
  v_override text;
  v_profile_value text;
  v_allowed boolean;
  v_permissions jsonb;
BEGIN
  FOR v_member IN
    SELECT
      member.id,
      member.role::text AS role,
      member.permission_overrides,
      profile.permissions AS profile_permissions
    FROM public.organization_members AS member
    LEFT JOIN public.organization_access_profiles AS profile
      ON profile.id = member.access_profile_id
     AND profile.organization_id = member.organization_id
  LOOP
    v_permissions := '{}'::jsonb;
    FOR v_area, v_action IN
      SELECT area, action
      FROM (VALUES
        ('dashboard', 'view'), ('dashboard', 'create'), ('dashboard', 'edit'), ('dashboard', 'delete'), ('dashboard', 'approve'),
        ('pos', 'view'), ('pos', 'create'), ('pos', 'edit'), ('pos', 'delete'), ('pos', 'approve'),
        ('products', 'view'), ('products', 'create'), ('products', 'edit'), ('products', 'delete'), ('products', 'approve'),
        ('orders', 'view'), ('orders', 'create'), ('orders', 'edit'), ('orders', 'delete'), ('orders', 'approve'),
        ('customers', 'view'), ('customers', 'create'), ('customers', 'edit'), ('customers', 'delete'), ('customers', 'approve'),
        ('receivables', 'view'), ('receivables', 'create'), ('receivables', 'edit'), ('receivables', 'delete'), ('receivables', 'approve'),
        ('end_of_day', 'view'), ('end_of_day', 'create'), ('end_of_day', 'edit'), ('end_of_day', 'delete'), ('end_of_day', 'approve'),
        ('accounting', 'view'), ('accounting', 'create'), ('accounting', 'edit'), ('accounting', 'delete'), ('accounting', 'approve'),
        ('financials', 'view'), ('financials', 'create'), ('financials', 'edit'), ('financials', 'delete'), ('financials', 'approve'),
        ('profitability', 'view'), ('profitability', 'create'), ('profitability', 'edit'), ('profitability', 'delete'), ('profitability', 'approve'),
        ('dead_stock', 'view'), ('dead_stock', 'create'), ('dead_stock', 'edit'), ('dead_stock', 'delete'), ('dead_stock', 'approve'),
        ('stock_take', 'view'), ('stock_take', 'create'), ('stock_take', 'edit'), ('stock_take', 'delete'), ('stock_take', 'approve'),
        ('price_history', 'view'), ('price_history', 'create'), ('price_history', 'edit'), ('price_history', 'delete'), ('price_history', 'approve'),
        ('smart_importer', 'view'), ('smart_importer', 'create'), ('smart_importer', 'edit'), ('smart_importer', 'delete'), ('smart_importer', 'approve'),
        ('website_sync', 'view'), ('website_sync', 'create'), ('website_sync', 'edit'), ('website_sync', 'delete'), ('website_sync', 'approve'),
        ('people_hr', 'view'), ('people_hr', 'create'), ('people_hr', 'edit'), ('people_hr', 'delete'), ('people_hr', 'approve'),
        ('team_access', 'view'), ('team_access', 'create'), ('team_access', 'edit'), ('team_access', 'delete'), ('team_access', 'approve'),
        ('pricing', 'view'), ('pricing', 'create'), ('pricing', 'edit'), ('pricing', 'delete'), ('pricing', 'approve'),
        ('audit_trail', 'view'), ('audit_trail', 'create'), ('audit_trail', 'edit'), ('audit_trail', 'delete'), ('audit_trail', 'approve'),
        ('settings', 'view'), ('settings', 'create'), ('settings', 'edit'), ('settings', 'delete'), ('settings', 'approve'),
        ('services', 'view'), ('services', 'create'), ('services', 'edit'), ('services', 'delete'), ('services', 'approve'),
        ('bookings', 'view'), ('bookings', 'create'), ('bookings', 'edit'), ('bookings', 'delete'), ('bookings', 'approve'),
        ('jobs', 'view'), ('jobs', 'create'), ('jobs', 'edit'), ('jobs', 'delete'), ('jobs', 'approve'),
        ('service_invoices', 'view'), ('service_invoices', 'create'), ('service_invoices', 'edit'), ('service_invoices', 'delete'), ('service_invoices', 'approve')
      ) AS permission(area, action)
    LOOP
      v_override := v_member.permission_overrides #>> ARRAY[v_area, v_action];
      v_profile_value := v_member.profile_permissions #>> ARRAY[v_area, v_action];

      IF v_member.role = 'owner' THEN
        v_allowed := true;
      ELSIF v_override IN ('true', 'false') THEN
        v_allowed := v_override = 'true';
      ELSIF v_profile_value IN ('true', 'false') THEN
        v_allowed := v_profile_value = 'true';
      ELSIF v_member.role = 'manager' THEN
        v_allowed := true;
      ELSIF v_member.role = 'cashier' THEN
        v_allowed := (v_area = 'dashboard' AND v_action = 'view')
          OR (v_area = 'pos' AND v_action IN ('view', 'create', 'edit', 'approve'))
          OR (v_area = 'products' AND v_action = 'view')
          OR (v_area = 'customers' AND v_action IN ('view', 'create', 'edit'))
          OR (v_area IN ('bookings', 'jobs') AND v_action IN ('view', 'create', 'edit'))
          OR (v_area = 'service_invoices' AND v_action IN ('view', 'create', 'edit', 'approve'))
          OR (v_area = 'people_hr' AND v_action = 'view');
      ELSE
        v_allowed := v_member.role = 'staff' AND v_area = 'people_hr' AND v_action = 'view';
      END IF;

      v_permissions := jsonb_set(
        v_permissions,
        ARRAY[v_area],
        COALESCE(v_permissions -> v_area, '{}'::jsonb) || jsonb_build_object(v_action, v_allowed),
        true
      );
    END LOOP;

    UPDATE public.organization_members
       SET permission_overrides = v_permissions,
           access_profile_id = NULL
     WHERE id = v_member.id;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_org_permission(
  _user_id uuid,
  _organization_id uuid,
  _area text,
  _action text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_overrides jsonb;
  v_value text;
BEGIN
  IF _user_id IS NULL OR _organization_id IS NULL OR _area IS NULL OR _action IS NULL
     OR _action NOT IN ('view', 'create', 'edit', 'delete', 'approve') THEN
    RETURN false;
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' AND _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  SELECT member.role::text, member.permission_overrides
    INTO v_role, v_overrides
    FROM public.organization_members AS member
   WHERE member.user_id = _user_id
     AND member.organization_id = _organization_id
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_role = 'owner' THEN
    RETURN true;
  END IF;

  v_value := v_overrides #>> ARRAY[_area, _action];
  RETURN v_value = 'true';
END;
$$;
