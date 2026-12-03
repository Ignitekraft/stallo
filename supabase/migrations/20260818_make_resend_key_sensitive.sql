-- Make tenant Resend API key a sensitive field and expose it only via the
-- managers-only view `organization_settings_sensitive`.

-- Revoke direct SELECT of the sensitive resend columns from the `authenticated` role
REVOKE SELECT (resend_api_key, resend_api_key_verified) ON public.organization_settings FROM authenticated;

-- Replace the sensitive view so it also includes the resend key fields and the
-- verified flag for owners/managers only.
CREATE OR REPLACE VIEW public.organization_settings_sensitive
WITH (security_invoker = on)
AS
SELECT
  id,
  organization_id,
  vat_number,
  sender_email,
  sender_name,
  reply_to_email,
  sender_domain_verified,
  resend_api_key,
  resend_api_key_verified
FROM public.organization_settings
WHERE has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::app_role[]);

GRANT SELECT ON public.organization_settings_sensitive TO authenticated;
