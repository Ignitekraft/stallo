-- Add email and WhatsApp integration fields to organization_settings
ALTER TABLE public.organization_settings
ADD COLUMN IF NOT EXISTS auto_send_email_receipt boolean NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS auto_send_whatsapp_receipt boolean NOT NULL DEFAULT false;
