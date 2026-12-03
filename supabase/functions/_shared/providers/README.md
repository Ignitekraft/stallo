# Payment and provider boundaries

## POS sales

Payment providers are not used to complete sales:

- `CASH` is completed through `checkout_order`.
- `TRANSFER` is recorded only after the cashier confirms the transfer arrived.
- `CARD` and `POS` are recorded only after the cashier confirms approval on an external terminal. The confirmation is stored for audit.
- `CREDIT` is recorded through the receivables flow.

The card and POS terminal confirmation RPC is restricted to pending POS sales and requires POS approval permission. It does not initialize or verify a provider payment.

## Online storefront

The storefront supports order requests and contact enquiries. It does not collect online card payments. Existing card checkout settings are removed when the sales-provider migration is applied; historical payment intents and storefront orders remain stored for reference.

## Flutterwave

Flutterwave is reserved for wallet funding and subscription checkout:

- `wallet` initializes wallet top-ups; `payment-webhook?provider=flutterwave` verifies matching successful top-ups before crediting the wallet.
- `subscription` starts tier checkout and independently verifies its return; the same signed webhook processes subscription events.
- The webhook ignores references that do not match a wallet top-up or subscription.

Configure `FLUTTERWAVE_SECRET_KEY` and `FLUTTERWAVE_SECRET_HASH` as Supabase server secrets. Neither value belongs in the mobile app or a public storefront. Paystack is no longer an active payment integration.

## Finance records

The financial dashboard can display stored transaction and settlement evidence and run internal reconciliation. It no longer calls Flutterwave settlement APIs. Provider and payment-intent tables are retained for historical records; their presence does not enable provider checkout.
