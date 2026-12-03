ALTER TABLE public.storefronts
  DROP CONSTRAINT IF EXISTS storefronts_template_key_check;

ALTER TABLE public.storefronts
  ADD CONSTRAINT storefronts_template_key_check
  CHECK (template_key IN ('minimal', 'editorial', 'bold', 'market', 'heritage'));
