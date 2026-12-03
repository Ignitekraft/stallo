-- Add email and WhatsApp integration fields to organization_settings
ALTER TABLE public.organization_settings
ADD COLUMN IF NOT EXISTS resend_api_key text,
ADD COLUMN IF NOT EXISTS resend_api_key_verified boolean NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS whatsapp_api_key text,
ADD COLUMN IF NOT EXISTS whatsapp_business_phone_id text,
ADD COLUMN IF NOT EXISTS whatsapp_verified boolean NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS setup_completed boolean NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS auto_send_email_receipt boolean NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS auto_send_whatsapp_receipt boolean NOT NULL DEFAULT false;

-- Create email receipts log table
CREATE TABLE IF NOT EXISTS public.email_receipts_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  customer_email text NOT NULL,
  status text NOT NULL DEFAULT 'pending', -- 'pending', 'sent', 'failed', 'bounced'
  error_message text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.email_receipts_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Org members can view email logs" ON public.email_receipts_log
  FOR SELECT TO authenticated USING (public.is_org_member(auth.uid(), organization_id));
CREATE INDEX IF NOT EXISTS idx_email_receipts_org ON public.email_receipts_log(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_receipts_order ON public.email_receipts_log(order_id);

-- Create WhatsApp receipts log table
CREATE TABLE IF NOT EXISTS public.whatsapp_receipts_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  customer_phone text NOT NULL,
  status text NOT NULL DEFAULT 'pending', -- 'pending', 'sent', 'failed', 'invalid_number'
  error_message text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.whatsapp_receipts_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Org members can view whatsapp logs" ON public.whatsapp_receipts_log
  FOR SELECT TO authenticated USING (public.is_org_member(auth.uid(), organization_id));
CREATE INDEX IF NOT EXISTS idx_whatsapp_receipts_org ON public.whatsapp_receipts_log(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_receipts_order ON public.whatsapp_receipts_log(order_id);

-- Add category filtering to products
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS tags text[] DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category);
CREATE INDEX IF NOT EXISTS idx_products_tags ON public.products USING GIN(tags);

-- Update trigger for organization_settings
DROP TRIGGER IF EXISTS trg_org_settings_updated ON public.organization_settings;
CREATE TRIGGER trg_org_settings_updated BEFORE UPDATE ON public.organization_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
