import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-plustive-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const rawBody = await req.text();
    const signature = req.headers.get("X-Plustive-Signature");
    const webhookSecret = Deno.env.get("PLUSTIVE_WEBHOOK_SECRET");
    if (!webhookSecret) throw new Error("PLUSTIVE_WEBHOOK_SECRET is not configured");
    if (!await verifySignature(rawBody, signature, webhookSecret)) {
      return json({ error: "invalid_signature" }, 401);
    }

    const event = JSON.parse(rawBody) as {
      event?: string;
      reference?: string;
      clientReference?: string;
      providerReference?: string;
      service?: string;
      failureReason?: string;
    };
    if (
      !["transaction.success", "transaction.failed"].includes(event.event ?? "") ||
      typeof event.clientReference !== "string" ||
      !/^[A-Za-z0-9_-]{16,110}$/.test(event.clientReference)
    ) return json({ error: "invalid_event" }, 400);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) throw new Error("Missing Supabase environment variables");
    const client = createClient(supabaseUrl, serviceKey);
    const { data: transaction, error: lookupError } = await client
      .from("wallet_transactions")
      .select("organization_id,client_reference,service,status")
      .eq("client_reference", event.clientReference)
      .eq("entry_type", "VTU_PURCHASE")
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (!transaction) return json({ received: true, ignored: true });

    const eventService = typeof event.service === "string" ? event.service.toUpperCase() : "";
    if (eventService && eventService.replace(/[^A-Z]/g, "") !== transaction.service?.replace(/[^A-Z]/g, "")) {
      return json({ error: "service_mismatch" }, 409);
    }

    const { error: settleError } = await client.rpc("wallet_settle_purchase", {
      _organization_id: transaction.organization_id,
      _client_reference: transaction.client_reference,
      _status: event.event === "transaction.success" ? "SUCCEEDED" : "FAILED",
      _provider_reference: event.reference ?? event.providerReference ?? null,
      _provider_result: {
        event: event.event,
        ...(event.failureReason ? { failureReason: event.failureReason } : {}),
      },
    });
    if (settleError) throw settleError;
    return json({ received: true, processed: true });
  } catch (error) {
    console.error("Could not process Plustive wallet webhook:", error);
    return json({ error: "webhook_processing_failed" }, 500);
  }
});

async function verifySignature(body: string, signature: string | null, secret: string) {
  if (!signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  const expected = `sha256=${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const actual = signature.toLowerCase();
  let mismatch = expected.length ^ actual.length;
  for (let index = 0; index < Math.min(expected.length, actual.length); index += 1) {
    mismatch |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return mismatch === 0;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
