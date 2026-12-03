-- Service-mode MVP tables for bookings, jobs, invoices, and service catalog

CREATE TABLE IF NOT EXISTS public.service_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.service_categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  description text,
  duration_minutes integer NOT NULL DEFAULT 60,
  price numeric(12,2) NOT NULL DEFAULT 0,
  default_staff_name text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  customer_phone text,
  customer_email text,
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
  scheduled_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 60,
  staff_name text,
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','confirmed','completed','cancelled')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL,
  service_id uuid NOT NULL REFERENCES public.services(id) ON DELETE RESTRICT,
  customer_name text NOT NULL,
  assigned_staff text,
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','confirmed','in_progress','completed','invoiced')),
  notes text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.service_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  customer_email text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('draft','pending','partial','paid','cancelled')),
  total_amount numeric(12,2) NOT NULL DEFAULT 0,
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.service_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.service_invoices(id) ON DELETE CASCADE,
  description text NOT NULL,
  quantity numeric(12,2) NOT NULL DEFAULT 1,
  unit_price numeric(12,2) NOT NULL DEFAULT 0,
  amount numeric(12,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS service_categories_org_idx ON public.service_categories(organization_id);
CREATE INDEX IF NOT EXISTS services_org_idx ON public.services(organization_id);
CREATE INDEX IF NOT EXISTS bookings_org_idx ON public.bookings(organization_id);
CREATE INDEX IF NOT EXISTS jobs_org_idx ON public.jobs(organization_id);
CREATE INDEX IF NOT EXISTS service_invoices_org_idx ON public.service_invoices(organization_id);

ALTER TABLE public.service_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_invoice_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org members can read service categories" ON public.service_categories;
CREATE POLICY "org members can read service categories" ON public.service_categories
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[]));

DROP POLICY IF EXISTS "org owners managers manage service categories" ON public.service_categories;
CREATE POLICY "org owners managers manage service categories" ON public.service_categories
FOR ALL TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]))
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "org members can read services" ON public.services;
CREATE POLICY "org members can read services" ON public.services
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[]));

DROP POLICY IF EXISTS "org owners managers manage services" ON public.services;
CREATE POLICY "org owners managers manage services" ON public.services
FOR ALL TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]))
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "org members can read bookings" ON public.bookings;
CREATE POLICY "org members can read bookings" ON public.bookings
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[]));

DROP POLICY IF EXISTS "org owners managers manage bookings" ON public.bookings;
CREATE POLICY "org owners managers manage bookings" ON public.bookings
FOR ALL TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]))
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "org members can read jobs" ON public.jobs;
CREATE POLICY "org members can read jobs" ON public.jobs
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[]));

DROP POLICY IF EXISTS "org owners managers manage jobs" ON public.jobs;
CREATE POLICY "org owners managers manage jobs" ON public.jobs
FOR ALL TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]))
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "org members can read service invoices" ON public.service_invoices;
CREATE POLICY "org members can read service invoices" ON public.service_invoices
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[]));

DROP POLICY IF EXISTS "org owners managers manage service invoices" ON public.service_invoices;
CREATE POLICY "org owners managers manage service invoices" ON public.service_invoices
FOR ALL TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]))
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "org members can read service invoice items" ON public.service_invoice_items;
CREATE POLICY "org members can read service invoice items" ON public.service_invoice_items
FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.service_invoices si
  WHERE si.id = service_invoice_items.invoice_id
    AND public.has_org_role(auth.uid(), si.organization_id, ARRAY['owner','manager','cashier','staff']::public.app_role[])
));

DROP POLICY IF EXISTS "org owners managers manage service invoice items" ON public.service_invoice_items;
CREATE POLICY "org owners managers manage service invoice items" ON public.service_invoice_items
FOR ALL TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.service_invoices si
  WHERE si.id = service_invoice_items.invoice_id
    AND public.has_org_role(auth.uid(), si.organization_id, ARRAY['owner','manager']::public.app_role[])
))
WITH CHECK (EXISTS (
  SELECT 1 FROM public.service_invoices si
  WHERE si.id = service_invoice_items.invoice_id
    AND public.has_org_role(auth.uid(), si.organization_id, ARRAY['owner','manager']::public.app_role[])
));

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_services_updated_at ON public.services;
CREATE TRIGGER trg_services_updated_at
BEFORE UPDATE ON public.services
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_bookings_updated_at ON public.bookings;
CREATE TRIGGER trg_bookings_updated_at
BEFORE UPDATE ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_jobs_updated_at ON public.jobs;
CREATE TRIGGER trg_jobs_updated_at
BEFORE UPDATE ON public.jobs
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_service_invoices_updated_at ON public.service_invoices;
CREATE TRIGGER trg_service_invoices_updated_at
BEFORE UPDATE ON public.service_invoices
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
