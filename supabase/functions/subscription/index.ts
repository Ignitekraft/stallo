import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface SubscriptionRequest {
  action: "overview" | "checkout" | "status" | "cancel";
  organization_id: string;
  tier_code?: string;
  idempotency_key?: string;
  tx_ref?: string;
  transaction_id?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const body = await req.json() as SubscriptionRequest;
    if (!isUuid(body.organization_id)) return json({ error: "invalid_organization" }, 400);
    if (!["overview", "checkout", "status", "cancel"].includes(body.action)) {
      return json({ error: "unsupported_action" }, 400);
    }

    const auth = await authorizeOrganizationMember(
      req,
      body.organization_id,
      ["checkout", "cancel"].includes(body.action) ? ["owner", "manager"] : undefined,
    );
    if (!auth.ok) return json({ error: auth.error }, auth.status);

    if (body.action === "overview") {
      if (["owner", "manager"].includes(auth.role)) {
        await cancelIncompleteCheckouts(auth, body.organization_id, 30);
      }
      const [{ data: tiers, error: tierError }, { data: subscriptions, error: subscriptionError }] =
        await Promise.all([
          auth.client.from("subscription_tiers")
            .select("code,name,price_ngn,max_inventory_items,max_branches,vtu_zero_markup")
            .eq("is_active", true)
            .order("price_ngn"),
          auth.client.from("merchant_subscriptions")
            .select("id,tier_code,status,tx_ref,checkout_url,current_period_start,current_period_end,created_at")
            .eq("merchant_id", body.organization_id)
            .order("created_at", { ascending: false })
            .limit(10),
        ]);
      if (tierError) throw tierError;
      if (subscriptionError) throw subscriptionError;
      const current = (subscriptions ?? []).find((subscription) =>
        subscription.status === "active" &&
        typeof subscription.current_period_end === "string" &&
        Date.parse(subscription.current_period_end) > Date.now()
      ) ?? null;
      return json({
        tiers: tiers ?? [],
        current_subscription: current,
        latest_subscription: subscriptions?.[0] ?? null,
      });
    }

    if (body.action === "checkout") {
      if (
        typeof body.tier_code !== "string" ||
        !/^tier_[1-3]$/.test(body.tier_code) ||
        typeof body.idempotency_key !== "string" ||
        !/^[A-Za-z0-9_-]{16,100}$/.test(body.idempotency_key)
      ) return json({ error: "invalid_checkout_request" }, 400);
      return await createCheckout(auth, body);
    }

    if (
      typeof body.tx_ref !== "string" ||
      !/^(?:tapkobo|stallo)_tier_[1-3]_[A-Za-z0-9_-]{16,120}$/.test(body.tx_ref)
    ) return json({ error: "invalid_subscription_reference" }, 400);

    if (body.action === "cancel") {
      return await cancelCheckout(auth, body);
    }

    if (
      (body.transaction_id !== undefined &&
        (typeof body.transaction_id !== "string" || !/^\d+$/.test(body.transaction_id)))
    ) return json({ error: "invalid_subscription_reference" }, 400);

    return await checkSubscriptionStatus(auth, body);
  } catch (error) {
    console.error("Subscription request failed:", error);
    return json({ error: "subscription_request_failed" }, 500);
  }
});

async function createCheckout(
  auth: Extract<Awaited<ReturnType<typeof authorizeOrganizationMember>>, { ok: true }>,
  body: SubscriptionRequest,
) {
  await cancelIncompleteCheckouts(auth, body.organization_id, 30);

  const { data: tier, error: tierError } = await auth.client
    .from("subscription_tiers")
    .select("code,name,price_ngn,subaccount_id")
    .eq("code", body.tier_code!)
    .eq("is_active", true)
    .maybeSingle();
  if (tierError) throw tierError;
  if (!tier) return json({ error: "subscription_tier_unavailable" }, 404);

  const { data: existing, error: existingError } = await auth.client
    .from("merchant_subscriptions")
    .select("status,tx_ref,checkout_url")
    .eq("merchant_id", body.organization_id)
    .eq("idempotency_key", body.idempotency_key!)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    if (existing.status === "pending" && existing.checkout_url && existing.tx_ref) {
      return json({ tx_ref: existing.tx_ref, checkout_url: existing.checkout_url });
    }
    return json({ error: "checkout_attempt_already_processed" }, 409);
  }

  const { data: active, error: activeError } = await auth.client
    .from("merchant_subscriptions")
    .select("id")
    .eq("merchant_id", body.organization_id)
    .eq("status", "active")
    .gt("current_period_end", new Date().toISOString())
    .limit(1)
    .maybeSingle();
  if (activeError) throw activeError;
  if (active) return json({ error: "subscription_already_active" }, 409);

  const { data: pending, error: pendingError } = await auth.client
    .from("merchant_subscriptions")
    .select("tier_code,tx_ref,checkout_url")
    .eq("merchant_id", body.organization_id)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (pendingError) throw pendingError;
  if (pending) {
    if (pending.tier_code === tier.code && pending.checkout_url && pending.tx_ref) {
      return json({ tx_ref: pending.tx_ref, checkout_url: pending.checkout_url });
    }
    return json({ error: "pending_subscription_checkout_exists" }, 409);
  }

  const [{ data: userResult, error: userError }, { data: organization, error: organizationError }, { data: settings, error: settingsError }] =
    await Promise.all([
      auth.userClient.auth.getUser(),
      auth.client.from("organizations").select("name").eq("id", body.organization_id).maybeSingle(),
      auth.client.from("organization_settings").select("business_name").eq("organization_id", body.organization_id).maybeSingle(),
    ]);
  if (userError) throw userError;
  if (organizationError) throw organizationError;
  if (settingsError) throw settingsError;
  if (!userResult.user?.email) return json({ error: "account_email_required" }, 422);

  const merchantName = settings?.business_name?.trim() || organization?.name?.trim();
  if (!merchantName) return json({ error: "business_name_required" }, 422);

  const txRef = `stallo_${tier.code}_${body.organization_id}_${crypto.randomUUID()}`;
  const { data: subscription, error: insertError } = await auth.client
    .from("merchant_subscriptions")
    .insert({
      merchant_id: body.organization_id,
      tier_code: tier.code,
      subaccount_id: tier.subaccount_id,
      expected_amount_ngn: tier.price_ngn,
      status: "pending",
      tx_ref: txRef,
      idempotency_key: body.idempotency_key,
    })
    .select("id")
    .single();
  if (insertError) {
    if (insertError.code === "23505") {
      const { data: concurrent, error: concurrentError } = await auth.client
        .from("merchant_subscriptions")
        .select("status,tx_ref,checkout_url")
        .eq("merchant_id", body.organization_id)
        .eq("idempotency_key", body.idempotency_key!)
        .maybeSingle();
      if (concurrentError) throw concurrentError;
      if (concurrent?.status === "pending" && concurrent.checkout_url && concurrent.tx_ref) {
        return json({ tx_ref: concurrent.tx_ref, checkout_url: concurrent.checkout_url });
      }
      return json({ error: "checkout_initialization_in_progress" }, 409);
    }
    throw insertError;
  }

  try {
    const secretKey = Deno.env.get("FLUTTERWAVE_SECRET_KEY");
    if (!secretKey) throw new Error("FLUTTERWAVE_SECRET_KEY is not configured");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    if (!supabaseUrl) throw new Error("SUPABASE_URL is not configured");
    const amount = Number(tier.price_ngn);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error("Invalid server-side subscription price");
    }

    const response = await fetch("https://api.flutterwave.com/v3/payments", {
      method: "POST",
      headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        tx_ref: txRef,
        amount,
        currency: "NGN",
        redirect_url: `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/subscription-payment-return`,
        customer: { email: userResult.user.email, name: merchantName },
        subaccounts: [{
          id: tier.subaccount_id,
          transaction_charge_type: "flat_subaccount",
          transaction_charge: 0,
        }],
        meta: {
          merchant_id: body.organization_id,
          tier_code: tier.code,
          subaccount_id: tier.subaccount_id,
        },
        customizations: {
          title: "Stallo subscription",
          description: `${tier.name} monthly subscription`,
        },
      }),
    });
    const envelope = await response.json() as {
      status?: string;
      message?: string;
      data?: { link?: string };
    };
    const checkoutUrl = envelope.data?.link;
    if (
      !response.ok ||
      envelope.status !== "success" ||
      typeof checkoutUrl !== "string" ||
      !isFlutterwaveCheckoutUrl(checkoutUrl)
    ) {
      throw new Error(envelope.message || "Flutterwave did not return a valid checkout link");
    }

    const { error: updateError } = await auth.client
      .from("merchant_subscriptions")
      .update({ checkout_url: checkoutUrl, updated_at: new Date().toISOString() })
      .eq("id", subscription.id)
      .eq("status", "pending");
    if (updateError) throw updateError;
    return json({ tx_ref: txRef, checkout_url: checkoutUrl });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Flutterwave checkout initialization failed";
    const { error: updateError } = await auth.client
      .from("merchant_subscriptions")
      .update({
        status: "cancelled",
        initialization_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", subscription.id)
      .eq("status", "pending");
    if (updateError) throw updateError;
    console.error("Could not initialize subscription checkout:", error);
    return json({ error: "flutterwave_initialization_failed" }, 502);
  }
}

async function cancelCheckout(
  auth: Extract<Awaited<ReturnType<typeof authorizeOrganizationMember>>, { ok: true }>,
  body: SubscriptionRequest,
) {
  const { data: cancelled, error: cancelError } = await auth.client
    .from("merchant_subscriptions")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("merchant_id", body.organization_id)
    .eq("tx_ref", body.tx_ref!)
    .eq("status", "pending")
    .select("status")
    .maybeSingle();
  if (cancelError) throw cancelError;
  if (cancelled) return json({ status: "cancelled", cancelled: true });

  const { data: existing, error: existingError } = await auth.client
    .from("merchant_subscriptions")
    .select("status")
    .eq("merchant_id", body.organization_id)
    .eq("tx_ref", body.tx_ref!)
    .maybeSingle();
  if (existingError) throw existingError;
  if (!existing) return json({ error: "subscription_not_found" }, 404);
  return json({ status: existing.status, cancelled: false });
}

async function cancelIncompleteCheckouts(
  auth: Extract<Awaited<ReturnType<typeof authorizeOrganizationMember>>, { ok: true }>,
  organizationId: string,
  olderThanMinutes?: number,
) {
  let query = auth.client
    .from("merchant_subscriptions")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("merchant_id", organizationId)
    .eq("status", "pending");
  if (olderThanMinutes !== undefined) {
    const staleBefore = new Date(Date.now() - olderThanMinutes * 60_000).toISOString();
    query = query.lt("updated_at", staleBefore);
  }
  const { error } = await query;
  if (error) throw error;
}

async function checkSubscriptionStatus(
  auth: Extract<Awaited<ReturnType<typeof authorizeOrganizationMember>>, { ok: true }>,
  body: SubscriptionRequest,
) {
  const { data: subscription, error } = await auth.client
    .from("merchant_subscriptions")
    .select("id,merchant_id,tier_code,status,tx_ref,flw_transaction_id,expected_amount_ngn,current_period_start,current_period_end,created_at")
    .eq("merchant_id", body.organization_id)
    .eq("tx_ref", body.tx_ref!)
    .maybeSingle();
  if (error) throw error;
  if (!subscription) return json({ error: "subscription_not_found" }, 404);

  let verificationResult: string | null = null;
  if (["pending", "cancelled"].includes(subscription.status) && body.transaction_id) {
    const secretKey = Deno.env.get("FLUTTERWAVE_SECRET_KEY");
    if (!secretKey) throw new Error("FLUTTERWAVE_SECRET_KEY is not configured");
    const response = await fetch(
      `https://api.flutterwave.com/v3/transactions/${body.transaction_id}/verify`,
      { headers: { Authorization: `Bearer ${secretKey}` } },
    );
    const envelope = await response.json() as {
      status?: string;
      message?: string;
      data?: Record<string, unknown>;
    };
    if (!response.ok || envelope.status !== "success" || !envelope.data) {
      return json({ error: "flutterwave_verification_unavailable" }, 502);
    }

    const payment = envelope.data;
    const paymentStatus = typeof payment.status === "string" ? payment.status.toLowerCase() : "";
    const paymentReference = typeof payment.tx_ref === "string" ? payment.tx_ref : "";
    const paymentAmount = typeof payment.amount === "number" || typeof payment.amount === "string"
      ? String(payment.amount)
      : null;
    const paymentCurrency = typeof payment.currency === "string" ? payment.currency : null;
    const amountIsValid = paymentAmount !== null &&
      toMinorUnits(paymentAmount) !== null &&
      toMinorUnits(paymentAmount) === toMinorUnits(String(subscription.expected_amount_ngn));
    const verifiedSuccess =
      String(payment.id) === body.transaction_id &&
      paymentStatus === "successful" &&
      paymentReference === body.tx_ref &&
      paymentCurrency === "NGN" &&
      amountIsValid;

    const { data: result, error: processError } = await auth.client.rpc("process_subscription_payment", {
      _tx_ref: body.tx_ref,
      _event_key: `return_${body.tx_ref}_${body.transaction_id}`,
      _payload: {
        source: "flutterwave_return_verification",
        transaction_id: body.transaction_id,
        tx_ref: body.tx_ref,
        status: paymentStatus,
      },
      _transaction_id: body.transaction_id,
      _amount: paymentAmount,
      _currency: paymentCurrency,
      _payment_status: paymentStatus,
      _verified_success: verifiedSuccess,
    });
    if (processError) throw processError;
    verificationResult = typeof result?.result === "string" ? result.result : "pending";
  }

  const { data: refreshed, error: refreshError } = await auth.client
    .from("merchant_subscriptions")
    .select("id,tier_code,status,tx_ref,flw_transaction_id,current_period_start,current_period_end,created_at")
    .eq("id", subscription.id)
    .single();
  if (refreshError) throw refreshError;
  return json({ subscription: refreshed, verification_result: verificationResult });
}

function isFlutterwaveCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "checkout.flutterwave.com" &&
      url.pathname.startsWith("/v3/hosted/pay/");
  } catch {
    return false;
  }
}

function toMinorUnits(value: string): bigint | null {
  if (!/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  try {
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  } catch {
    return null;
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
