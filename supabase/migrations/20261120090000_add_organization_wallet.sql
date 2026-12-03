CREATE TABLE public.wallet_accounts (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  balance_kobo bigint NOT NULL DEFAULT 0 CHECK (balance_kobo >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  client_reference text NOT NULL CHECK (length(btrim(client_reference)) BETWEEN 1 AND 120),
  entry_type text NOT NULL CHECK (entry_type IN ('TOP_UP', 'VTU_PURCHASE', 'REVERSAL')),
  service text CHECK (service IS NULL OR service IN ('AIRTIME', 'DATA', 'CABLE_TV', 'ELECTRICITY')),
  direction text NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  status text NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  balance_after_kobo bigint CHECK (balance_after_kobo >= 0),
  provider text,
  provider_reference text,
  provider_transaction_id text,
  payment_method text,
  recipient jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(recipient) = 'object'),
  provider_result jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provider_result) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (organization_id, client_reference),
  UNIQUE (organization_id, provider, provider_transaction_id),
  CHECK (
    (entry_type = 'TOP_UP' AND direction = 'CREDIT' AND service IS NULL)
    OR (entry_type = 'VTU_PURCHASE' AND direction = 'DEBIT' AND service IS NOT NULL)
    OR (entry_type = 'REVERSAL' AND direction = 'CREDIT')
  )
);

CREATE INDEX wallet_transactions_org_created_idx
  ON public.wallet_transactions (organization_id, created_at DESC);

CREATE INDEX wallet_transactions_pending_idx
  ON public.wallet_transactions (organization_id, status, created_at DESC)
  WHERE status IN ('PENDING', 'PROCESSING');

ALTER TABLE public.wallet_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY wallet_accounts_read ON public.wallet_accounts
  FOR SELECT TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'wallet', 'view'));

CREATE POLICY wallet_transactions_read ON public.wallet_transactions
  FOR SELECT TO authenticated
  USING (public.has_org_permission(auth.uid(), organization_id, 'wallet', 'view'));

GRANT SELECT ON public.wallet_accounts, public.wallet_transactions TO authenticated;
GRANT ALL ON public.wallet_accounts, public.wallet_transactions TO service_role;
REVOKE INSERT, UPDATE, DELETE ON public.wallet_accounts, public.wallet_transactions FROM anon, authenticated;

UPDATE public.organization_members AS member
SET permission_overrides = jsonb_set(
  COALESCE(member.permission_overrides, '{}'::jsonb),
  '{wallet}',
  COALESCE(member.permission_overrides -> 'wallet', '{}'::jsonb)
    || jsonb_build_object(
      'view', member.role::text IN ('owner', 'manager', 'cashier'),
      'create', member.role::text IN ('owner', 'manager', 'cashier'),
      'approve', member.role::text IN ('owner', 'manager'),
      'edit', member.role::text IN ('owner', 'manager'),
      'delete', member.role::text IN ('owner', 'manager')
    ),
  true
)
WHERE member.permission_overrides -> 'wallet' IS NULL;

CREATE OR REPLACE FUNCTION public.has_org_permission(
  _user_id uuid,
  _organization_id uuid,
  _area text,
  _action text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_overrides jsonb;
  v_value text;
BEGIN
  IF _user_id IS NULL OR _organization_id IS NULL OR _area IS NULL OR _action IS NULL
     OR _action NOT IN ('view', 'create', 'edit', 'delete', 'approve') THEN
    RETURN false;
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role' AND _user_id IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  SELECT member.role::text, member.permission_overrides
    INTO v_role, v_overrides
    FROM public.organization_members AS member
   WHERE member.user_id = _user_id
     AND member.organization_id = _organization_id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_role = 'owner' THEN
    RETURN true;
  END IF;

  v_value := v_overrides #>> ARRAY[_area, _action];
  IF v_value IN ('true', 'false') THEN
    RETURN v_value = 'true';
  END IF;
  IF _area = 'wallet' THEN
    RETURN (v_role IN ('manager', 'cashier') AND _action IN ('view', 'create'))
      OR (v_role = 'manager' AND _action IN ('edit', 'delete', 'approve'));
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.wallet_start_topup(
  _organization_id uuid,
  _user_id uuid,
  _client_reference text,
  _amount_kobo bigint
) RETURNS public.wallet_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_transaction public.wallet_transactions;
BEGIN
  IF _amount_kobo < 10000 OR _amount_kobo > 100000000
    OR length(btrim(_client_reference)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Top-up amount must be between NGN 100 and NGN 1,000,000';
  END IF;
  INSERT INTO public.wallet_transactions (
    organization_id, user_id, client_reference, entry_type, direction,
    status, amount_kobo, provider, payment_method
  ) VALUES (
    _organization_id, _user_id, _client_reference, 'TOP_UP', 'CREDIT',
    'PENDING', _amount_kobo, 'flutterwave', 'CARD'
  )
  ON CONFLICT (organization_id, client_reference) DO NOTHING;

  SELECT * INTO v_transaction
  FROM public.wallet_transactions
  WHERE organization_id = _organization_id
    AND client_reference = _client_reference
    AND entry_type = 'TOP_UP';
  IF NOT FOUND OR v_transaction.amount_kobo <> _amount_kobo THEN
    RAISE EXCEPTION 'Top-up reference was already used for a different request';
  END IF;
  RETURN v_transaction;
END;
$$;

CREATE OR REPLACE FUNCTION public.wallet_reserve_purchase(
  _organization_id uuid,
  _user_id uuid,
  _client_reference text,
  _service text,
  _amount_kobo bigint,
  _recipient jsonb
) RETURNS public.wallet_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_account public.wallet_accounts;
  v_existing public.wallet_transactions;
  v_transaction public.wallet_transactions;
BEGIN
  IF _service NOT IN ('AIRTIME', 'DATA', 'CABLE_TV', 'ELECTRICITY')
    OR _amount_kobo <= 0
    OR jsonb_typeof(_recipient) <> 'object'
    OR length(btrim(_client_reference)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid wallet purchase';
  END IF;

  SELECT * INTO v_existing
  FROM public.wallet_transactions
  WHERE organization_id = _organization_id
    AND client_reference = _client_reference
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.entry_type <> 'VTU_PURCHASE'
      OR v_existing.service <> _service
      OR v_existing.amount_kobo <> _amount_kobo
      OR v_existing.recipient <> _recipient THEN
      RAISE EXCEPTION 'Client reference was already used for a different purchase';
    END IF;
    RETURN v_existing;
  END IF;

  INSERT INTO public.wallet_accounts (organization_id)
  VALUES (_organization_id)
  ON CONFLICT (organization_id) DO NOTHING;

  SELECT * INTO v_account
  FROM public.wallet_accounts
  WHERE organization_id = _organization_id
  FOR UPDATE;

  IF v_account.balance_kobo < _amount_kobo THEN
    RAISE EXCEPTION 'Insufficient wallet balance';
  END IF;

  UPDATE public.wallet_accounts
  SET balance_kobo = balance_kobo - _amount_kobo,
      updated_at = now()
  WHERE organization_id = _organization_id
  RETURNING * INTO v_account;

  INSERT INTO public.wallet_transactions (
    organization_id, user_id, client_reference, entry_type, service,
    direction, status, amount_kobo, balance_after_kobo, provider,
    recipient
  ) VALUES (
    _organization_id, _user_id, _client_reference, 'VTU_PURCHASE', _service,
    'DEBIT', 'PROCESSING', _amount_kobo, v_account.balance_kobo, 'plustive',
    _recipient
  )
  RETURNING * INTO v_transaction;

  RETURN v_transaction;
END;
$$;

CREATE OR REPLACE FUNCTION public.wallet_settle_purchase(
  _organization_id uuid,
  _client_reference text,
  _status text,
  _provider_reference text,
  _provider_result jsonb
) RETURNS public.wallet_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_transaction public.wallet_transactions;
  v_account public.wallet_accounts;
BEGIN
  IF _status NOT IN ('PROCESSING', 'SUCCEEDED', 'FAILED')
    OR jsonb_typeof(_provider_result) <> 'object' THEN
    RAISE EXCEPTION 'Invalid wallet transaction result';
  END IF;

  SELECT * INTO v_transaction
  FROM public.wallet_transactions
  WHERE organization_id = _organization_id
    AND client_reference = _client_reference
    AND entry_type = 'VTU_PURCHASE'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet purchase was not found';
  END IF;

  IF v_transaction.status IN ('SUCCEEDED', 'FAILED') THEN
    RETURN v_transaction;
  END IF;

  IF _status = 'FAILED' THEN
    INSERT INTO public.wallet_accounts (organization_id)
    VALUES (_organization_id)
    ON CONFLICT (organization_id) DO NOTHING;

    SELECT * INTO v_account
    FROM public.wallet_accounts
    WHERE organization_id = _organization_id
    FOR UPDATE;

    UPDATE public.wallet_accounts
    SET balance_kobo = balance_kobo + v_transaction.amount_kobo,
        updated_at = now()
    WHERE organization_id = _organization_id
    RETURNING * INTO v_account;

    INSERT INTO public.wallet_transactions (
      organization_id, user_id, client_reference, entry_type, service,
      direction, status, amount_kobo, balance_after_kobo, provider,
      provider_reference, provider_result, completed_at
    ) VALUES (
      _organization_id, v_transaction.user_id,
      'reversal:' || v_transaction.client_reference, 'REVERSAL',
      v_transaction.service, 'CREDIT', 'SUCCEEDED',
      v_transaction.amount_kobo, v_account.balance_kobo, 'plustive',
      _provider_reference, _provider_result, now()
    )
    ON CONFLICT (organization_id, client_reference) DO NOTHING;
  END IF;

  UPDATE public.wallet_transactions
  SET status = _status,
      provider_reference = COALESCE(_provider_reference, provider_reference),
      provider_result = _provider_result,
      updated_at = now(),
      completed_at = CASE WHEN _status IN ('SUCCEEDED', 'FAILED') THEN now() ELSE NULL END
  WHERE id = v_transaction.id
  RETURNING * INTO v_transaction;

  RETURN v_transaction;
END;
$$;

CREATE OR REPLACE FUNCTION public.wallet_apply_verified_topup(
  _organization_id uuid,
  _client_reference text,
  _provider_transaction_id text,
  _verified_amount_kobo bigint,
  _provider_result jsonb
) RETURNS public.wallet_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_transaction public.wallet_transactions;
  v_account public.wallet_accounts;
BEGIN
  IF length(btrim(_provider_transaction_id)) = 0
    OR _verified_amount_kobo <= 0
    OR jsonb_typeof(_provider_result) <> 'object' THEN
    RAISE EXCEPTION 'Invalid verified wallet top-up';
  END IF;

  SELECT * INTO v_transaction
  FROM public.wallet_transactions
  WHERE organization_id = _organization_id
    AND client_reference = _client_reference
    AND entry_type = 'TOP_UP'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet top-up was not found';
  END IF;
  IF v_transaction.amount_kobo <> _verified_amount_kobo THEN
    RAISE EXCEPTION 'Verified payment amount does not match the wallet top-up';
  END IF;
  IF v_transaction.status = 'SUCCEEDED' THEN
    RETURN v_transaction;
  END IF;
  IF v_transaction.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Wallet top-up cannot be credited in its current state';
  END IF;

  INSERT INTO public.wallet_accounts (organization_id)
  VALUES (_organization_id)
  ON CONFLICT (organization_id) DO NOTHING;

  SELECT * INTO v_account
  FROM public.wallet_accounts
  WHERE organization_id = _organization_id
  FOR UPDATE;

  UPDATE public.wallet_accounts
  SET balance_kobo = balance_kobo + _verified_amount_kobo,
      updated_at = now()
  WHERE organization_id = _organization_id
  RETURNING * INTO v_account;

  UPDATE public.wallet_transactions
  SET status = 'SUCCEEDED',
      direction = 'CREDIT',
      balance_after_kobo = v_account.balance_kobo,
      provider = 'flutterwave',
      provider_transaction_id = _provider_transaction_id,
      provider_result = _provider_result,
      completed_at = now(),
      updated_at = now()
  WHERE id = v_transaction.id
  RETURNING * INTO v_transaction;

  RETURN v_transaction;
END;
$$;

REVOKE ALL ON FUNCTION public.wallet_reserve_purchase(uuid, uuid, text, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.wallet_settle_purchase(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.wallet_apply_verified_topup(uuid, text, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.wallet_start_topup(uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wallet_reserve_purchase(uuid, uuid, text, text, bigint, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.wallet_settle_purchase(uuid, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.wallet_apply_verified_topup(uuid, text, text, bigint, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.wallet_start_topup(uuid, uuid, text, bigint) TO service_role;
