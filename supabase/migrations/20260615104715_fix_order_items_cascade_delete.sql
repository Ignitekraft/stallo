-- Fix order_items foreign key to include ON DELETE CASCADE
ALTER TABLE public.order_items
DROP CONSTRAINT order_items_product_id_fkey;

ALTER TABLE public.order_items
ADD CONSTRAINT order_items_product_id_fkey
FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
