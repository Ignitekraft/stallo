
-- Extensions
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =========================================================
-- webhook_endpoints
-- =========================================================
CREATE TABLE public.webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  secret text NOT NULL DEFAULT encode(extensions.gen_random_bytes(32), 'hex'),
  events text[] NOT NULL DEFAULT ARRAY['*']::text[],
  platform text NOT NULL DEFAULT 'custom',
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_endpoints TO authenticated;
GRANT ALL ON public.webhook_endpoints TO service_role;

ALTER TABLE public.webhook_endpoints ENABLE ROW LEVEL SECURITY;

CREATE POLICY "managers read webhook_endpoints" ON public.webhook_endpoints
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::app_role,'manager'::app_role]));

CREATE POLICY "managers insert webhook_endpoints" ON public.webhook_endpoints
FOR INSERT TO authenticated
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::app_role,'manager'::app_role]));

CREATE POLICY "managers update webhook_endpoints" ON public.webhook_endpoints
FOR UPDATE TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::app_role,'manager'::app_role]));

CREATE POLICY "managers delete webhook_endpoints" ON public.webhook_endpoints
FOR DELETE TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::app_role,'manager'::app_role]));

-- =========================================================
-- webhook_deliveries (log)
-- =========================================================
CREATE TABLE public.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  endpoint_id uuid NOT NULL REFERENCES public.webhook_endpoints(id) ON DELETE CASCADE,
  event text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'sent',
  response_status int,
  response_body text,
  request_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX webhook_deliveries_org_created_idx ON public.webhook_deliveries(organization_id, created_at DESC);

GRANT SELECT ON public.webhook_deliveries TO authenticated;
GRANT ALL ON public.webhook_deliveries TO service_role;

ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "managers read webhook_deliveries" ON public.webhook_deliveries
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::app_role,'manager'::app_role]));

-- =========================================================
-- Dispatch function: signs payload + posts to matching endpoints
-- =========================================================
CREATE OR REPLACE FUNCTION public.dispatch_webhooks(_org uuid, _event text, _payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  ep record;
  body text;
  sig text;
  req_id bigint;
BEGIN
  IF _org IS NULL THEN RETURN; END IF;
  body := _payload::text;
  FOR ep IN
    SELECT * FROM public.webhook_endpoints
    WHERE organization_id = _org
      AND active = true
      AND (_event = ANY(events) OR '*' = ANY(events))
  LOOP
    sig := encode(extensions.hmac(body::bytea, ep.secret::bytea, 'sha256'), 'hex');
    BEGIN
      SELECT net.http_post(
        url := ep.url,
        body := _payload,
        headers := jsonb_build_object(
          'Content-Type','application/json',
          'X-TapKobo-Event', _event,
          'X-TapKobo-Signature', 'sha256=' || sig,
          'X-TapKobo-Delivery', gen_random_uuid()::text
        ),
        timeout_milliseconds := 8000
      ) INTO req_id;

      INSERT INTO public.webhook_deliveries(organization_id, endpoint_id, event, payload, status, request_id)
      VALUES (_org, ep.id, _event, _payload, 'sent', req_id);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.webhook_deliveries(organization_id, endpoint_id, event, payload, status, response_body)
      VALUES (_org, ep.id, _event, _payload, 'failed', SQLERRM);
    END;
  END LOOP;
END$$;

-- =========================================================
-- Triggers: orders, products, inventory
-- =========================================================
CREATE OR REPLACE FUNCTION public.trg_order_webhook()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ev text; pl jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN ev := 'order.created';
  ELSE ev := 'order.updated';
  END IF;
  pl := jsonb_build_object(
    'event', ev,
    'order', jsonb_build_object(
      'id', NEW.id,
      'reference_id', NEW.reference_id,
      'subtotal', NEW.subtotal,
      'tax', NEW.tax,
      'discount', NEW.discount,
      'total_amount', NEW.total_amount,
      'status', NEW.status,
      'payment_method', NEW.payment_method,
      'branch_name', NEW.branch_name,
      'customer_id', NEW.customer_id,
      'created_at', NEW.created_at,
      'updated_at', NEW.updated_at
    )
  );
  PERFORM public.dispatch_webhooks(NEW.organization_id, ev, pl);
  RETURN NEW;
END$$;

DROP TRIGGER IF EXISTS orders_webhook ON public.orders;
CREATE TRIGGER orders_webhook AFTER INSERT OR UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.trg_order_webhook();

CREATE OR REPLACE FUNCTION public.trg_product_webhook()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ev text; pl jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN ev := 'product.created';
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.dispatch_webhooks(OLD.organization_id, 'product.deleted',
      jsonb_build_object('event','product.deleted','product', jsonb_build_object('id', OLD.id, 'sku', OLD.sku)));
    RETURN OLD;
  ELSE ev := 'product.updated';
  END IF;
  pl := jsonb_build_object('event', ev, 'product', to_jsonb(NEW));
  PERFORM public.dispatch_webhooks(NEW.organization_id, ev, pl);
  RETURN NEW;
END$$;

DROP TRIGGER IF EXISTS products_webhook ON public.products;
CREATE TRIGGER products_webhook AFTER INSERT OR UPDATE OR DELETE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.trg_product_webhook();

CREATE OR REPLACE FUNCTION public.trg_inventory_webhook()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pl jsonb; org uuid; sku_val text;
BEGIN
  SELECT organization_id, sku INTO org, sku_val FROM public.products WHERE id = NEW.product_id;
  IF org IS NULL THEN RETURN NEW; END IF;
  pl := jsonb_build_object(
    'event','inventory.updated',
    'inventory', jsonb_build_object(
      'product_id', NEW.product_id,
      'sku', sku_val,
      'branch_name', NEW.branch_name,
      'current_stock', NEW.current_stock,
      'reorder_point', NEW.reorder_point
    )
  );
  PERFORM public.dispatch_webhooks(org, 'inventory.updated', pl);
  RETURN NEW;
END$$;

DROP TRIGGER IF EXISTS inventory_webhook ON public.inventory;
CREATE TRIGGER inventory_webhook AFTER INSERT OR UPDATE ON public.inventory
FOR EACH ROW EXECUTE FUNCTION public.trg_inventory_webhook();

-- updated_at trigger for webhook_endpoints
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END$$;

DROP TRIGGER IF EXISTS webhook_endpoints_touch ON public.webhook_endpoints;
CREATE TRIGGER webhook_endpoints_touch BEFORE UPDATE ON public.webhook_endpoints
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
