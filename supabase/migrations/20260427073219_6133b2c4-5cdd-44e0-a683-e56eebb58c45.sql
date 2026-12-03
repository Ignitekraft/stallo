-- Add image and variation to products
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS variation text;

-- Public storage bucket for product images
INSERT INTO storage.buckets (id, name, public)
VALUES ('product-images', 'product-images', true)
ON CONFLICT (id) DO NOTHING;

-- Public storage bucket for generated receipts (PDFs)
INSERT INTO storage.buckets (id, name, public)
VALUES ('receipts', 'receipts', true)
ON CONFLICT (id) DO NOTHING;

-- Storage policies: product-images (public read, authenticated write/update/delete)
DO $$ BEGIN
  CREATE POLICY "product-images public read" ON storage.objects
    FOR SELECT USING (bucket_id = 'product-images');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "product-images auth write" ON storage.objects
    FOR INSERT TO authenticated WITH CHECK (bucket_id = 'product-images');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "product-images auth update" ON storage.objects
    FOR UPDATE TO authenticated USING (bucket_id = 'product-images');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "product-images auth delete" ON storage.objects
    FOR DELETE TO authenticated USING (bucket_id = 'product-images');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Storage policies: receipts (public read, authenticated write)
DO $$ BEGIN
  CREATE POLICY "receipts public read" ON storage.objects
    FOR SELECT USING (bucket_id = 'receipts');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "receipts auth write" ON storage.objects
    FOR INSERT TO authenticated WITH CHECK (bucket_id = 'receipts');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "receipts auth update" ON storage.objects
    FOR UPDATE TO authenticated USING (bucket_id = 'receipts');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;