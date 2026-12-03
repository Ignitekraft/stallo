ALTER TABLE public.provider_subaccounts
  DROP CONSTRAINT IF EXISTS provider_subaccounts_provider_check;

ALTER TABLE public.provider_subaccounts
  ADD CONSTRAINT provider_subaccounts_provider_check
  CHECK (provider IN ('paystack', 'flutterwave'));