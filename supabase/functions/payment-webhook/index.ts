import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { getPaymentProvider } from "../_shared/providers/registry.ts";
import type { PaymentProvider } from "../_shared/providers/payment-provider.ts";
import {
  ProviderAuthenticationError,
  type ProviderEvent,
} from "../_shared/providers/types.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, verif-hash",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface WalletTopUp {
  organization_id: string;
  client_reference: string;
  amount_kobo: number | string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (new URL(req.url).searchParams.get("provider")?.toLowerCase() !== "flutterwave") {
    return json({ error: "unsupported_provider" }, 400);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) throw new Error("Missing Supabase service configuration");
    const client = createClient(supabaseUrl, serviceKey);
    const provider = getPaymentProvider("flutterwave");
    const result = await provider.processWebhook(
      await req.text(),
      req.headers.get("verif-hash"),
    );
    if (!result.supported) {
      console.info("Ignoring unsupported Flutterwave event", { operation: result.operation });
      return json({ received: true, ignored: true });
    }

    const event = result.value;
    const reference = event.paymentIntentReference ?? event.transaction.providerReference;
    if (!reference) return json({ error: "provider_event_missing_reference" }, 400);

    const { data: subscription, error: subscriptionError } = await client
      .from("merchant_subscriptions")
      .select("tx_ref")
      .eq("tx_ref", reference)
      .maybeSingle();
    if (subscriptionError) throw subscriptionError;
    if (subscription) return await processSubscriptionWebhook(client, event, reference, provider);

    const { data: topUp, error: topUpError } = await client
      .from("wallet_transactions")
      .select("organization_id,client_reference,amount_kobo")
      .eq("provider", "flutterwave")
      .eq("client_reference", reference)
      .eq("entry_type", "TOP_UP")
      .maybeSingle();
    if (topUpError) throw topUpError;
    if (!topUp) return json({ received: true, ignored: true });

    const status = event.transaction.status?.toLowerCase() ?? "";
    if (status === "failed" || status === "cancelled") {
      const { error } = await client
        .from("wallet_transactions")
        .update({
          status: "FAILED",
          provider_result: { provider: "flutterwave", status },
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", topUp.organization_id)
        .eq("client_reference", topUp.client_reference)
        .eq("entry_type", "TOP_UP")
        .eq("status", "PENDING");
      if (error) throw error;
      return json({ received: true, processed: true, wallet_topup: true });
    }
    if (status !== "successful") {
      return json({ received: true, processed: false, wallet_topup: true });
    }

    const verification = await provider.verifyTransaction(
      event.transaction.providerTransactionId,
      reference,
    );
    if (!verification.supported) {
      return json({ error: "wallet_topup_verification_unsupported" }, 422);
    }
    const verified = verification.value;
    if (
      verified.providerTransactionId !== event.transaction.providerTransactionId ||
      verified.providerReference !== reference ||
      verified.status?.toLowerCase() !== "successful" ||
      !verified.amount ||
      verified.amount.currency !== "NGN" ||
      decimalToMinorUnits(verified.amount.amount) !== BigInt(topUp.amount_kobo) * 10_000n
    ) {
      return json({ error: "wallet_topup_verification_failed" }, 422);
    }
    if (
      event.transaction.amount &&
      (event.transaction.amount.currency !== verified.amount.currency ||
        decimalToMinorUnits(event.transaction.amount.amount) !== decimalToMinorUnits(verified.amount.amount))
    ) {
      return json({ error: "wallet_topup_amount_mismatch" }, 422);
    }

    const { error: applyError } = await client.rpc("wallet_apply_verified_topup", {
      _organization_id: topUp.organization_id,
      _client_reference: topUp.client_reference,
      _provider_transaction_id: verified.providerTransactionId,
      _verified_amount_kobo: Number(topUp.amount_kobo),
      _provider_result: {
        provider: "flutterwave",
        status: "successful",
        currency: verified.amount.currency,
      },
    });
    if (applyError) throw applyError;
    return json({ received: true, processed: true, wallet_topup: true });
  } catch (error) {
    if (error instanceof ProviderAuthenticationError) {
      return json({ error: "invalid_webhook_signature" }, 401);
    }
    console.error("Flutterwave wallet/subscription webhook processing failed:", error);
    return json({ error: "webhook_processing_failed" }, 500);
  }
});

async function processSubscriptionWebhook(
  client: ReturnType<typeof createClient>,
  event: ProviderEvent,
  txRef: string,
  provider: PaymentProvider,
) {
  const providerStatus = event.transaction.status?.toLowerCase() ?? "";
  let verifiedAmount: string | null = null;
  let verifiedCurrency: string | null = null;
  let verifiedSuccess = false;

  if (providerStatus === "successful") {
    const verification = await provider.verifyTransaction(
      event.transaction.providerTransactionId,
      txRef,
    );
    if (!verification.supported) {
      return json({ error: "subscription_verification_unsupported" }, 422);
    }
    const transaction = verification.value;
    verifiedAmount = transaction.amount?.amount ?? null;
    verifiedCurrency = transaction.amount?.currency ?? null;
    verifiedSuccess =
      transaction.providerTransactionId === event.transaction.providerTransactionId &&
      transaction.providerReference === txRef &&
      transaction.status?.toLowerCase() === "successful" &&
      verifiedCurrency === "NGN" &&
      verifiedAmount !== null;
  } else if (!["failed", "cancelled"].includes(providerStatus)) {
    return json({ received: true, processed: false, subscription: true });
  }

  const eventKey = `flutterwave:${event.providerEventId}`;
  const { data: result, error } = await client.rpc("process_subscription_payment", {
    _tx_ref: txRef,
    _event_key: eventKey,
    _payload: {
      event: event.eventType,
      transaction_id: event.transaction.providerTransactionId,
      tx_ref: txRef,
      status: providerStatus,
      currency: verifiedCurrency,
    },
    _transaction_id: event.transaction.providerTransactionId,
    _amount: verifiedAmount,
    _currency: verifiedCurrency,
    _payment_status: providerStatus,
    _verified_success: verifiedSuccess,
  });
  if (error) throw error;

  const processingResult = typeof result?.result === "string" ? result.result : "unknown";
  if (processingResult === "amount_mismatch" || processingResult === "verification_failed") {
    console.error("Flutterwave subscription payment did not match its server-side tier:", {
      txRef,
      transactionId: event.transaction.providerTransactionId,
      result: processingResult,
    });
  }
  return json({
    received: true,
    processed: ["activated", "already_active", "payment_not_successful"].includes(processingResult),
    duplicate: processingResult === "duplicate",
    subscription: true,
    result: processingResult,
  });
}

function decimalToMinorUnits(amount: string): bigint {
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(amount);
  if (!match || (match[2]?.length ?? 0) > 6) {
    throw new Error("Provider returned an invalid monetary amount");
  }
  return BigInt(match[1]) * 1_000_000n +
    BigInt((match[2] ?? "").padEnd(6, "0") || "0");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
