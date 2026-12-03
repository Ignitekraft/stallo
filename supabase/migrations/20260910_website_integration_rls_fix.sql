-- Fix website integration RLS so org members can create and manage integration records.
DROP POLICY IF EXISTS "Users can view their org integrations" ON public.website_integrations;
DROP POLICY IF EXISTS "Admin users can manage integrations" ON public.website_integrations;
DROP POLICY IF EXISTS "Members can manage their org integrations" ON public.website_integrations;
DROP POLICY IF EXISTS "Members can update their org integrations" ON public.website_integrations;
DROP POLICY IF EXISTS "Owners and managers can delete integrations" ON public.website_integrations;

DROP POLICY IF EXISTS "Users can view sync logs for their org" ON public.sync_logs;
DROP POLICY IF EXISTS "Members can create sync logs for their org" ON public.sync_logs;

CREATE POLICY "Users can view their org integrations"
  ON public.website_integrations
  FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY "Members can manage their org integrations"
  ON public.website_integrations
  FOR INSERT TO authenticated
  WITH CHECK (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY "Members can update their org integrations"
  ON public.website_integrations
  FOR UPDATE TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id))
  WITH CHECK (public.is_org_member(auth.uid(), organization_id));

CREATE POLICY "Owners and managers can delete integrations"
  ON public.website_integrations
  FOR DELETE TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "Users can view sync logs for their org"
  ON public.sync_logs
  FOR SELECT TO authenticated
  USING (
    integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );

CREATE POLICY "Members can create sync logs for their org"
  ON public.sync_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    integration_id IN (
      SELECT id FROM public.website_integrations
      WHERE public.is_org_member(auth.uid(), organization_id)
    )
  );
