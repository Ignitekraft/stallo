CREATE TABLE public.manual_pos_payment_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  order_id uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.manual_pos_payment_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_pos_payment_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.manual_pos_payment_confirmations TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_manual_pos_payment(_order_id uuid)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_order public.orders;
  v_completed public.orders;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = _order_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.payment_method <> 'POS' THEN
    RAISE EXCEPTION 'POS_ORDER_NOT_FOUND';
  END IF;

  IF NOT public.has_org_permission(auth.uid(), v_order.organization_id, 'pos', 'approve') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF v_order.status = 'PAID'
    AND EXISTS (
      SELECT 1
      FROM public.manual_pos_payment_confirmations
      WHERE order_id = _order_id
        AND organization_id = v_order.organization_id
    ) THEN
    RETURN v_order;
  END IF;

  IF v_order.status <> 'PENDING' THEN
    RAISE EXCEPTION 'POS_ORDER_NOT_PENDING';
  END IF;

  PERFORM set_config('tapkobo.verified_order_status', _order_id::text, true);
  SELECT * INTO v_completed
  FROM public.checkout_order_internal(_order_id, 'POS');

  INSERT INTO public.manual_pos_payment_confirmations
    (organization_id, order_id, confirmed_by)
  VALUES (v_order.organization_id, _order_id, auth.uid());

  PERFORM public.post_order_financial_ledger_transaction(_order_id);

  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_manual_pos_payment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_manual_pos_payment(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
