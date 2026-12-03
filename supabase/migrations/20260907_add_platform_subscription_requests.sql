-- Track manual subscription upgrade requests submitted by organizations.
CREATE TABLE IF NOT EXISTS public.platform_subscription_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  requested_plan text NOT NULL,
  payer_name text NOT NULL,
  payment_reference text NOT NULL,
  amount text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_subscription_requests_org
  ON public.platform_subscription_requests(organization_id);

CREATE INDEX IF NOT EXISTS idx_platform_subscription_requests_status
  ON public.platform_subscription_requests(status);
