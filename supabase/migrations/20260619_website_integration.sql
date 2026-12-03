-- Website Integrations Table
CREATE TABLE IF NOT EXISTS public.website_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  website_name VARCHAR(255) NOT NULL,
  website_url VARCHAR(500) NOT NULL,
  api_base_url VARCHAR(500) NOT NULL,
  api_key VARCHAR(500) NOT NULL,
  webhook_secret VARCHAR(500) NOT NULL,
  sync_products BOOLEAN DEFAULT true,
  sync_orders BOOLEAN DEFAULT true,
  product_sync_direction VARCHAR(50) DEFAULT 'bidirectional' CHECK (product_sync_direction IN ('tapkobo_to_website', 'website_to_tapkobo', 'bidirectional')),
  status VARCHAR(50) DEFAULT 'inactive' CHECK (status IN ('active', 'inactive', 'error')),
  last_sync TIMESTAMP,
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now(),
  
  CONSTRAINT unique_org_website UNIQUE(organization_id, website_name)
);

-- Sync Logs Table (for debugging/monitoring)
CREATE TABLE IF NOT EXISTS public.sync_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL REFERENCES public.website_integrations(id) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  source VARCHAR(50) NOT NULL CHECK (source IN ('tapkobo', 'website')),
  data JSONB,
  status VARCHAR(50) DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'failed')),
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  
  FOREIGN KEY (integration_id) REFERENCES public.website_integrations(id) ON DELETE CASCADE
);

ALTER TABLE public.sync_logs
  ADD COLUMN IF NOT EXISTS integration_id uuid REFERENCES public.website_integrations(id) ON DELETE CASCADE;

-- Index for faster queries
CREATE INDEX IF NOT EXISTS idx_website_integrations_org ON public.website_integrations(organization_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_integration ON public.sync_logs(integration_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_status ON public.sync_logs(status);
CREATE INDEX IF NOT EXISTS idx_sync_logs_created ON public.sync_logs(created_at);

-- Enable RLS
ALTER TABLE public.website_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;

-- RLS Policies for website_integrations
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

-- RLS Policies for sync_logs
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
