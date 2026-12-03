CREATE OR REPLACE VIEW public.daily_summary AS
SELECT
  date_trunc('day', COALESCE(o.paid_at, o.created_at))::date AS day,
  o.branch_name,
  COALESCE(o.payment_method, 'UNKNOWN') AS payment_method,
  COUNT(*) AS order_count,
  SUM(o.total_amount) AS total_sales,
  SUM(o.tax) AS total_tax,
  SUM(o.discount) AS total_discount,
  SUM(o.subtotal) AS total_subtotal,
  COALESCE(SUM(items.cogs), 0) AS total_cost,
  SUM(o.subtotal) - COALESCE(SUM(items.cogs), 0) AS gross_profit,
  o.organization_id
FROM public.orders o
LEFT JOIN (
  SELECT oi.order_id, SUM(oi.quantity * COALESCE(p.cost_price, 0)) AS cogs
  FROM public.order_items oi
  JOIN public.products p ON p.id = oi.product_id
  GROUP BY oi.order_id
) items ON items.order_id = o.id
WHERE o.status = 'PAID'
GROUP BY 1, 2, 3, 11;

ALTER VIEW public.daily_summary SET (security_invoker = on);

CREATE OR REPLACE VIEW public.low_stock_alerts AS
SELECT
  i.id AS inventory_id,
  i.product_id,
  p.sku,
  p.name,
  i.branch_name,
  i.current_stock,
  i.reorder_point,
  (i.reorder_point - i.current_stock) AS deficit,
  i.organization_id
FROM public.inventory i
JOIN public.products p ON p.id = i.product_id
WHERE i.current_stock <= i.reorder_point;

ALTER VIEW public.low_stock_alerts SET (security_invoker = on);
