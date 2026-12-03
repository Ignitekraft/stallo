-- Close cross-org data leaks on admin/platform tables.
CREATE OR REPLACE FUNCTION public.is_platform_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins
    WHERE user_id = _user_id
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_platform_admin(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(uuid) TO authenticated, service_role;

ALTER TABLE public.admin_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_subscription_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.website_sync_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin actions read org scoped" ON public.admin_actions;
DROP POLICY IF EXISTS "admin actions insert org scoped" ON public.admin_actions;
DROP POLICY IF EXISTS "admin actions update admin only" ON public.admin_actions;
DROP POLICY IF EXISTS "admin actions delete admin only" ON public.admin_actions;
CREATE POLICY "admin actions read org scoped"
  ON public.admin_actions
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR organization_id IN (
      SELECT organization_id FROM public.organization_members WHERE user_id = auth.uid()
    )
    OR performed_by = auth.uid()
  );
CREATE POLICY "admin actions insert org scoped"
  ON public.admin_actions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR (
      organization_id IN (
        SELECT organization_id FROM public.organization_members WHERE user_id = auth.uid()
      )
      AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
      AND performed_by = auth.uid()
    )
  );
CREATE POLICY "admin actions update admin only"
  ON public.admin_actions
  FOR UPDATE TO authenticated
  USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "admin actions delete admin only"
  ON public.admin_actions
  FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS "org delete requests read scoped" ON public.organization_deletion_requests;
DROP POLICY IF EXISTS "org delete requests insert scoped" ON public.organization_deletion_requests;
DROP POLICY IF EXISTS "org delete requests update admin only" ON public.organization_deletion_requests;
DROP POLICY IF EXISTS "org delete requests delete admin only" ON public.organization_deletion_requests;
CREATE POLICY "org delete requests read scoped"
  ON public.organization_deletion_requests
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR organization_id IN (
      SELECT organization_id FROM public.organization_members WHERE user_id = auth.uid()
    )
    OR requested_by = auth.uid()
  );
CREATE POLICY "org delete requests insert scoped"
  ON public.organization_deletion_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(auth.uid(), organization_id)
    AND requested_by = auth.uid()
    AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
  );
CREATE POLICY "org delete requests update admin only"
  ON public.organization_deletion_requests
  FOR UPDATE TO authenticated
  USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "org delete requests delete admin only"
  ON public.organization_deletion_requests
  FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS "platform admins read admin only" ON public.platform_admins;
DROP POLICY IF EXISTS "platform admins insert admin only" ON public.platform_admins;
DROP POLICY IF EXISTS "platform admins update admin only" ON public.platform_admins;
DROP POLICY IF EXISTS "platform admins delete admin only" ON public.platform_admins;
CREATE POLICY "platform admins read admin only"
  ON public.platform_admins
  FOR SELECT TO authenticated
  USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "platform admins insert admin only"
  ON public.platform_admins
  FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin(auth.uid()));
CREATE POLICY "platform admins update admin only"
  ON public.platform_admins
  FOR UPDATE TO authenticated
  USING (public.is_platform_admin(auth.uid()));
CREATE POLICY "platform admins delete admin only"
  ON public.platform_admins
  FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS "platform subscription read scoped" ON public.platform_subscription_requests;
DROP POLICY IF EXISTS "platform subscription insert scoped" ON public.platform_subscription_requests;
DROP POLICY IF EXISTS "platform subscription update scoped" ON public.platform_subscription_requests;
DROP POLICY IF EXISTS "platform subscription delete admin only" ON public.platform_subscription_requests;
CREATE POLICY "platform subscription read scoped"
  ON public.platform_subscription_requests
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR organization_id IN (
      SELECT organization_id FROM public.organization_members WHERE user_id = auth.uid()
    )
  );
CREATE POLICY "platform subscription insert scoped"
  ON public.platform_subscription_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(auth.uid(), organization_id)
    AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
  );
CREATE POLICY "platform subscription update scoped"
  ON public.platform_subscription_requests
  FOR UPDATE TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR (
      organization_id IN (
        SELECT organization_id FROM public.organization_members WHERE user_id = auth.uid()
      )
      AND public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role])
    )
  );
CREATE POLICY "platform subscription delete admin only"
  ON public.platform_subscription_requests
  FOR DELETE TO authenticated
  USING (public.is_platform_admin(auth.uid()));

DROP POLICY IF EXISTS "website sync jobs read org scoped" ON public.website_sync_jobs;
DROP POLICY IF EXISTS "website sync jobs insert org scoped" ON public.website_sync_jobs;
DROP POLICY IF EXISTS "website sync jobs update org scoped" ON public.website_sync_jobs;
DROP POLICY IF EXISTS "website sync jobs delete org scoped" ON public.website_sync_jobs;
CREATE POLICY "website sync jobs read org scoped"
  ON public.website_sync_jobs
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );
CREATE POLICY "website sync jobs insert org scoped"
  ON public.website_sync_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );
CREATE POLICY "website sync jobs update org scoped"
  ON public.website_sync_jobs
  FOR UPDATE TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );
CREATE POLICY "website sync jobs delete org scoped"
  ON public.website_sync_jobs
  FOR DELETE TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );
