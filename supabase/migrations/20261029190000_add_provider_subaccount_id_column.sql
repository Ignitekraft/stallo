ALTER TABLE public.provider_subaccounts
  ADD COLUMN IF NOT EXISTS provider_subaccount_id text NULL;

UPDATE public.provider_subaccounts
SET provider_subaccount_id = provider_account_code
WHERE provider = 'flutterwave'
  AND provider_subaccount_id IS NULL;