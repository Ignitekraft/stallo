CREATE TABLE public.wallet_user_security (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  transaction_pin_hash text,
  failed_pin_attempts integer NOT NULL DEFAULT 0 CHECK (failed_pin_attempts >= 0),
  pin_locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.wallet_user_security ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wallet_user_security FROM anon, authenticated;
GRANT ALL ON public.wallet_user_security TO service_role;

CREATE OR REPLACE FUNCTION public.wallet_has_transaction_pin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.wallet_user_security
    WHERE user_id = auth.uid()
      AND transaction_pin_hash IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.wallet_set_transaction_pin(
  _pin text,
  _current_pin text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_security public.wallet_user_security;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'Transaction PIN must contain exactly six digits';
  END IF;

  SELECT * INTO v_security
  FROM public.wallet_user_security
  WHERE user_id = v_user_id
  FOR UPDATE;

  IF FOUND AND v_security.transaction_pin_hash IS NOT NULL THEN
    IF v_security.pin_locked_until IS NOT NULL AND v_security.pin_locked_until > now() THEN
      RETURN false;
    END IF;

    IF _current_pin IS NULL
      OR _current_pin !~ '^[0-9]{6}$'
      OR extensions.crypt(_current_pin, v_security.transaction_pin_hash) <> v_security.transaction_pin_hash THEN
      UPDATE public.wallet_user_security
      SET failed_pin_attempts = failed_pin_attempts + 1,
          pin_locked_until = CASE
            WHEN failed_pin_attempts + 1 >= 5 THEN now() + interval '15 minutes'
            ELSE pin_locked_until
          END,
          updated_at = now()
      WHERE user_id = v_user_id;
      RETURN false;
    END IF;
  END IF;

  INSERT INTO public.wallet_user_security (
    user_id,
    transaction_pin_hash,
    failed_pin_attempts,
    pin_locked_until,
    updated_at
  ) VALUES (
    v_user_id,
    extensions.crypt(_pin, extensions.gen_salt('bf', 12)),
    0,
    NULL,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    transaction_pin_hash = EXCLUDED.transaction_pin_hash,
    failed_pin_attempts = 0,
    pin_locked_until = NULL,
    updated_at = now();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.wallet_verify_transaction_pin(
  _user_id uuid,
  _pin text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_security public.wallet_user_security;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' OR _user_id IS NULL THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT * INTO v_security
  FROM public.wallet_user_security
  WHERE user_id = _user_id
  FOR UPDATE;

  IF NOT FOUND OR v_security.transaction_pin_hash IS NULL THEN
    RETURN false;
  END IF;
  IF v_security.pin_locked_until IS NOT NULL AND v_security.pin_locked_until > now() THEN
    RETURN false;
  END IF;

  IF COALESCE(_pin, '') ~ '^[0-9]{6}$'
    AND extensions.crypt(_pin, v_security.transaction_pin_hash) = v_security.transaction_pin_hash THEN
    UPDATE public.wallet_user_security
    SET failed_pin_attempts = 0, pin_locked_until = NULL, updated_at = now()
    WHERE user_id = _user_id;
    RETURN true;
  END IF;

  UPDATE public.wallet_user_security
  SET failed_pin_attempts = failed_pin_attempts + 1,
      pin_locked_until = CASE
        WHEN failed_pin_attempts + 1 >= 5 THEN now() + interval '15 minutes'
        ELSE pin_locked_until
      END,
      updated_at = now()
  WHERE user_id = _user_id;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.wallet_has_transaction_pin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.wallet_set_transaction_pin(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.wallet_verify_transaction_pin(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wallet_has_transaction_pin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wallet_set_transaction_pin(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.wallet_verify_transaction_pin(uuid, text) TO service_role;
