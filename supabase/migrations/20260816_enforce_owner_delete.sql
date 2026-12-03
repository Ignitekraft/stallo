-- Enforce owner-only execution for delete_organization_cascade

CREATE OR REPLACE FUNCTION public.delete_organization_cascade(org_id UUID)
RETURNS void AS $$
BEGIN
  -- Only owners may call this RPC
  IF NOT public.has_org_role(auth.uid(), org_id, ARRAY['owner'::public.app_role]) THEN
    RAISE EXCEPTION 'Only organization owners can delete the organization';
  END IF;

  -- Remove logs and delivery records first
  DELETE FROM public.sync_logs WHERE organization_id = org_id;
  DELETE FROM public.webhook_deliveries WHERE organization_id = org_id;

  -- Remove webhooks and integrations
  DELETE FROM public.webhook_endpoints WHERE organization_id = org_id;
  DELETE FROM public.website_integrations WHERE organization_id = org_id;

  -- Messaging / receipts
  DELETE FROM public.email_receipts_log WHERE organization_id = org_id;
  DELETE FROM public.whatsapp_receipts_log WHERE organization_id = org_id;

  -- Price/stock history and movements
  DELETE FROM public.price_history WHERE organization_id = org_id;
  DELETE FROM public.stock_movements WHERE product_id IN (SELECT id FROM public.products WHERE organization_id = org_id);
  DELETE FROM public.inventory WHERE organization_id = org_id;

  -- Customers, debts and payments
  DELETE FROM public.customer_debts WHERE organization_id = org_id;
  DELETE FROM public.debt_payments WHERE organization_id = org_id;

  -- Orders and items (delete items referencing orders first)
  DELETE FROM public.order_items WHERE order_id IN (SELECT id FROM public.orders WHERE organization_id = org_id);
  DELETE FROM public.orders WHERE organization_id = org_id;

  -- Customers and products
  DELETE FROM public.customers WHERE organization_id = org_id;
  DELETE FROM public.products WHERE organization_id = org_id;

  -- Branches
  DELETE FROM public.branches WHERE organization_id = org_id;

  -- Invites, API keys, members, settings
  DELETE FROM public.organization_invites WHERE organization_id = org_id;
  DELETE FROM public.api_keys WHERE organization_id = org_id;
  DELETE FROM public.organization_members WHERE organization_id = org_id;
  DELETE FROM public.organization_settings WHERE organization_id = org_id;

  -- Finally remove the organization row
  DELETE FROM public.organizations WHERE id = org_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Restrict and grant execute
REVOKE ALL ON FUNCTION public.delete_organization_cascade(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_organization_cascade(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_organization_cascade(UUID) TO service_role;
