CREATE OR REPLACE FUNCTION public.dispatch_notification_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_token text;
BEGIN
  FOR v_token IN
    SELECT DISTINCT device.expo_push_token
    FROM public.push_device_tokens AS device
    WHERE device.user_id = NEW.user_id
       OR (
         NEW.user_id IS NULL
         AND NEW.organization_id IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM public.organization_members AS member
           WHERE member.organization_id = NEW.organization_id
             AND member.user_id = device.user_id
         )
       )
  LOOP
    PERFORM net.http_post(
      url := 'https://exp.host/--/api/v2/push/send',
      body := jsonb_build_object(
        'to', v_token,
        'title', 'Stallo',
        'body', 'You have a new notification. Tap to view it.',
        'sound', 'default',
        'data', jsonb_build_object('notificationId', NEW.id, 'url', '/notifications')
      ),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 10000
    );
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_account_security_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account password changed', 'Your Stallo account password was changed.', 'ACCOUNT');
  ELSIF NEW.email IS DISTINCT FROM OLD.email THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account email changed', 'The email on your Stallo account was changed.', 'ACCOUNT');
  ELSIF NEW.phone IS DISTINCT FROM OLD.phone THEN
    INSERT INTO public.notifications (organization_id, user_id, title, body, type)
    VALUES (NULL, NEW.id, 'Account phone changed', 'The phone number on your Stallo account was changed.', 'ACCOUNT');
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_platform_fee_settlement_item(
  _settlement_item_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_item public.settlement_record_items;
  v_settlement public.settlement_records;
  v_fee public.platform_fee_transactions;
  v_ledger_id uuid;
  v_reversal_entries jsonb;
BEGIN
  SELECT * INTO v_item
  FROM public.settlement_record_items
  WHERE id = _settlement_item_id;
  IF NOT FOUND OR v_item.platform_fee_transaction_id IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_settlement
  FROM public.settlement_records
  WHERE id = v_item.settlement_record_id
    AND organization_id = v_item.organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Settlement record for fee evidence was not found';
  END IF;

  UPDATE public.platform_fee_transactions
  SET provider_processing_fee = v_item.provider_fees,
      merchant_proceeds = CASE
        WHEN v_settlement.status = 'SETTLED' THEN v_item.net_amount
        ELSE merchant_proceeds
      END,
      provider_settlement_reference = v_settlement.provider_settlement_id,
      collected_amount = CASE
        WHEN v_settlement.status = 'SETTLED' THEN v_item.platform_fees
        ELSE collected_amount
      END,
      status = CASE
        WHEN v_settlement.status = 'REVERSED' AND collected_amount > 0 THEN 'REVERSED'
        WHEN v_settlement.status = 'FAILED' AND status = 'PENDING' THEN 'FAILED'
        WHEN v_settlement.status = 'SETTLED'
          AND v_item.platform_fees = fee_amount AND fee_amount > 0 THEN 'COLLECTED'
        WHEN v_settlement.status = 'SETTLED'
          AND v_item.platform_fees > 0 AND v_item.platform_fees <> fee_amount THEN 'ADJUSTED'
        WHEN v_settlement.status = 'SETTLED'
          AND v_item.platform_fees = 0 AND fee_amount > 0 THEN 'FAILED'
        ELSE status
      END,
      collected_at = CASE
        WHEN v_settlement.status = 'SETTLED' AND v_item.platform_fees > 0
          THEN COALESCE(collected_at, v_settlement.settled_at, now())
        ELSE collected_at
      END,
      reversal_reference = CASE
        WHEN v_settlement.status = 'REVERSED' AND collected_amount > 0
          THEN v_settlement.provider_settlement_id
        ELSE reversal_reference
      END,
      updated_at = now()
  WHERE id = v_item.platform_fee_transaction_id
    AND organization_id = v_item.organization_id
  RETURNING * INTO v_fee;

  IF v_settlement.status = 'SETTLED' AND v_item.platform_fees > 0 THEN
    SELECT id INTO v_ledger_id
    FROM public.financial_ledger_transactions
    WHERE organization_id = v_fee.organization_id
      AND source_type = 'PLATFORM_FEE_COLLECTION'
      AND source_id = v_fee.id;
    IF NOT FOUND THEN
      PERFORM public.post_financial_ledger_transaction(
        v_fee.organization_id,
        v_fee.currency,
        'PLATFORM_FEE_COLLECTION',
        v_fee.id,
        'Provider-confirmed platform fee collection',
        jsonb_build_array(
          jsonb_build_object(
            'account_code', 'PROVIDER_CLEARING',
            'entry_type', 'DEBIT',
            'amount', v_item.platform_fees,
            'description', 'Platform fee received through provider settlement'
          ),
          jsonb_build_object(
            'account_code', 'PLATFORM_FEE_REVENUE',
            'entry_type', 'CREDIT',
            'amount', v_item.platform_fees,
            'description', 'Stallo platform fee revenue'
          )
        )
      );
    END IF;
  ELSIF v_settlement.status = 'REVERSED' THEN
    SELECT id INTO v_ledger_id
    FROM public.financial_ledger_transactions
    WHERE organization_id = v_fee.organization_id
      AND source_type = 'PLATFORM_FEE_COLLECTION'
      AND source_id = v_fee.id;
    IF FOUND AND NOT EXISTS (
      SELECT 1
      FROM public.financial_ledger_transactions
      WHERE organization_id = v_fee.organization_id
        AND reversal_of = v_ledger_id
    ) THEN
      SELECT jsonb_agg(jsonb_build_object(
        'account_code', entry.account_code,
        'entry_type', CASE entry.entry_type WHEN 'DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
        'amount', entry.amount,
        'description', 'Reversal of ' || COALESCE(entry.description, 'platform fee collection')
      ))
      INTO v_reversal_entries
      FROM public.financial_ledger_entries AS entry
      WHERE entry.organization_id = v_fee.organization_id
        AND entry.transaction_id = v_ledger_id;

      PERFORM public.post_financial_ledger_transaction(
        v_fee.organization_id,
        v_fee.currency,
        'PLATFORM_FEE_REVERSAL',
        v_fee.id,
        'Provider-confirmed platform fee reversal',
        v_reversal_entries,
        v_ledger_id
      );
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_storefront_domain_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.custom_domain IS NOT NULL THEN
    NEW.custom_domain := lower(btrim(NEW.custom_domain));
  END IF;

  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.custom_domain_verified := false;
      NEW.custom_domain_verification_token := gen_random_uuid()::text;
    ELSE
      IF NEW.custom_domain_verified IS DISTINCT FROM OLD.custom_domain_verified
        OR NEW.custom_domain_verification_token IS DISTINCT FROM OLD.custom_domain_verification_token THEN
        RAISE EXCEPTION 'Custom domain verification fields are managed by Stallo';
      END IF;

      IF NEW.custom_domain IS DISTINCT FROM OLD.custom_domain THEN
        NEW.custom_domain_verified := false;
        NEW.custom_domain_verification_token := gen_random_uuid()::text;
      END IF;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
