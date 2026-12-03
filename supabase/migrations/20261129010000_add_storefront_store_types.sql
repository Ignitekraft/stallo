ALTER TABLE public.storefronts
  ADD COLUMN store_type text NOT NULL DEFAULT 'products'
  CHECK (store_type IN ('products', 'services', 'combined'));

ALTER TABLE public.storefronts
  DROP CONSTRAINT IF EXISTS storefronts_template_key_check;

ALTER TABLE public.storefronts
  ADD CONSTRAINT storefronts_template_key_check
  CHECK (template_key IN (
    'minimal', 'editorial', 'bold', 'market', 'heritage',
    'service_studio', 'service_portfolio', 'service_appointments'
  ));
