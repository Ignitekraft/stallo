CREATE OR REPLACE VIEW public.audit_trail_movements
WITH (security_barrier = true, security_invoker = false)
AS
SELECT
  movement.id,
  movement.organization_id,
  movement.product_id,
  product.name AS product_name,
  product.sku AS product_sku,
  movement.type,
  movement.quantity,
  movement.reason,
  movement.reference_id,
  movement.branch_name,
  movement.created_at,
  movement.created_by
FROM public.stock_movements AS movement
LEFT JOIN public.products AS product
  ON product.id = movement.product_id
 AND product.organization_id = movement.organization_id
WHERE public.has_org_permission(
  auth.uid(),
  movement.organization_id,
  'audit_trail',
  'view'
);

REVOKE ALL ON TABLE public.audit_trail_movements FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.audit_trail_movements TO authenticated, service_role;
