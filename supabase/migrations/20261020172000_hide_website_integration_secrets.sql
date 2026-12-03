REVOKE SELECT ON TABLE public.website_integrations FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  organization_id,
  website_name,
  website_url,
  api_base_url,
  sync_products,
  sync_orders,
  product_sync_direction,
  status,
  last_sync,
  error_message,
  created_at,
  updated_at,
  inventory_deduction_branches
) ON TABLE public.website_integrations TO authenticated;

DROP POLICY IF EXISTS "Members can manage their org integrations" ON public.website_integrations;
CREATE POLICY "Owners and managers can create their org integrations"
  ON public.website_integrations
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_org_role(
      auth.uid(),
      organization_id,
      ARRAY['owner'::public.app_role, 'manager'::public.app_role]
    )
  );

DROP POLICY IF EXISTS "Members can update their org integrations" ON public.website_integrations;
CREATE POLICY "Owners and managers can update their org integrations"
  ON public.website_integrations
  FOR UPDATE TO authenticated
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
