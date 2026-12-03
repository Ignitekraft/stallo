ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_order_id_fkey;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_order_id_fkey
  FOREIGN KEY (order_id)
  REFERENCES public.orders(id)
  ON DELETE SET NULL;
