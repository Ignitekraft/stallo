import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const services = ["AIRTIME", "DATA", "CABLE_TV", "ELECTRICITY"] as const;
type Service = typeof services[number];

interface WalletRequest {
  action: "overview" | "catalog" | "topup" | "topup-status" | "verify" | "verify-pin" | "purchase" | "transaction-status";
  organization_id: string;
  service?: Service;
  amount_kobo?: number;
  transaction_pin?: string;
  client_reference?: string;
  provider_reference?: string;
  product_id?: string;
  network_id?: string;
  recipient?: string;
  meter_type?: "prepaid" | "postpaid";
}

interface WalletAuth {
  serviceClient: SupabaseClient;
  userClient: SupabaseClient;
  userId: string;
}

interface WalletCatalogItem {
  id: string;
  name: string;
  price?: number;
  network?: string;
  validity?: string;
  biller?: string;
  available?: boolean;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const body = await req.json() as WalletRequest;
    if (!isUuid(body.organization_id)) return json({ error: "invalid_organization" }, 400);
    const auth = await authorize(req, body.organization_id);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    const permission = body.action === "overview" || body.action === "catalog" || body.action === "topup-status" || body.action === "transaction-status"
      ? "view"
      : body.action === "topup" || body.action === "purchase" || body.action === "verify" || body.action === "verify-pin"
      ? "create"
      : "approve";
    const { data: allowed, error: permissionError } = await auth.value.userClient.rpc("has_org_permission", {
      _user_id: auth.value.userId,
      _organization_id: body.organization_id,
      _area: "wallet",
      _action: permission,
    });
    if (permissionError) throw permissionError;
    if (allowed !== true) return json({ error: "forbidden" }, 403);

    switch (body.action) {
      case "overview":
        return json(await overview(auth.value.serviceClient, body.organization_id));
      case "catalog":
        return json(await catalog(body.service));
      case "topup":
        return json(await startTopup(auth.value, body));
      case "topup-status":
        return json(await topupStatus(auth.value, body));
      case "verify":
        return json(await verifyBill(body));
      case "verify-pin":
        return json(await verifyTransactionPin(auth.value, body));
      case "purchase": {
        if (!await hasZeroMarkupVtuEntitlement(auth.value.serviceClient, body.organization_id)) {
          return json({ error: "VTU_PERK_REQUIRES_ACTIVE_SUBSCRIPTION" }, 402);
        }
        return json(await purchase(auth.value, body));
      }
      case "transaction-status":
        return json(await transactionStatus(auth.value, body));
      default:
        return json({ error: "unsupported_action" }, 400);
    }
  } catch (error) {
    console.error("Wallet request failed:", error);
    return json(
      { error: error instanceof Error ? error.message : "wallet_request_failed" },
      400,
    );
  }
});

async function authorize(req: Request, organizationId: string): Promise<
  | { ok: true; value: WalletAuth }
  | { ok: false; status: number; error: string }
> {
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authorization = req.headers.get("Authorization");
  if (!url || !anonKey || !serviceKey) throw new Error("Missing Supabase environment variables");
  if (!authorization?.startsWith("Bearer ")) return { ok: false, status: 401, error: "unauthenticated" };
  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data, error } = await userClient.auth.getUser();
  if (error || !data.user) return { ok: false, status: 401, error: "unauthenticated" };
  const serviceClient = createClient(url, serviceKey);
  const { data: membership, error: memberError } = await serviceClient
    .from("organization_members")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("user_id", data.user.id)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!membership) return { ok: false, status: 403, error: "forbidden" };
  return { ok: true, value: { serviceClient, userClient, userId: data.user.id } };
}

async function overview(client: SupabaseClient, organizationId: string) {
  const [{ data: account, error: accountError }, { data: transactions, error: transactionsError }] = await Promise.all([
    client.from("wallet_accounts").select("balance_kobo,updated_at").eq("organization_id", organizationId).maybeSingle(),
    client.from("wallet_transactions").select("id,client_reference,entry_type,service,direction,status,amount_kobo,balance_after_kobo,provider_reference,payment_method,recipient,created_at,completed_at").eq("organization_id", organizationId).order("created_at", { ascending: false }).limit(50),
  ]);
  if (accountError) throw accountError;
  if (transactionsError) throw transactionsError;
  return { balance_kobo: Number(account?.balance_kobo ?? 0), transactions: transactions ?? [] };
}

async function hasZeroMarkupVtuEntitlement(client: SupabaseClient, organizationId: string) {
  const { data: subscription, error: subscriptionError } = await client
    .from("merchant_subscriptions")
    .select("tier_code")
    .eq("merchant_id", organizationId)
    .eq("status", "active")
    .gt("current_period_end", new Date().toISOString())
    .order("current_period_end", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;
  if (!subscription) return false;

  const { data: tier, error: tierError } = await client
    .from("subscription_tiers")
    .select("vtu_zero_markup")
    .eq("code", subscription.tier_code)
    .maybeSingle();
  if (tierError) throw tierError;
  return tier?.vtu_zero_markup === true;
}

async function catalog(service?: Service) {
  if (service && !services.includes(service)) throw new Error("Unsupported service");
  const suffix = service === "DATA"
    ? "/plans?service=data"
    : service === "CABLE_TV"
    ? "/cabletv/products"
    : service === "ELECTRICITY"
    ? "/electricity/products"
    : service === "AIRTIME"
    ? "/networks"
    : "/billers";
  return plustiveRequest(suffix, { method: "GET" });
}

async function resolveAirtimeNetworkId(networkKey: string) {
  const expectedKey = networkKey.toLowerCase();
  if (!["mtn", "airtel", "glo", "9mobile"].includes(expectedKey)) {
    throw new Error("Unsupported airtime network");
  }

  const response = await catalog("AIRTIME");
  const networks = unwrapCatalogItems(response);
  const network = networks.find((item) => item.available !== false && providerNetworkKey(item) === expectedKey);
  if (!network) throw new Error("The selected airtime network is not available in the provider catalog");

  const providerId = network.id ?? network.networkId ?? network.network_id ?? network.productId ?? network.product_id;
  if (providerId === undefined || providerId === null || String(providerId).trim() === "") {
    throw new Error("The provider catalog did not include an ID for the selected airtime network");
  }
  return String(providerId);
}

function unwrapCatalogItems(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) throw new Error("The provider network catalog response is invalid");

  for (const key of ["data", "networks", "items", "results"]) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate.filter(isRecord);
    if (isRecord(candidate)) {
      for (const nestedKey of ["networks", "items", "results"]) {
        if (Array.isArray(candidate[nestedKey])) return (candidate[nestedKey] as unknown[]).filter(isRecord);
      }
    }
  }
  throw new Error("The provider network catalog response is invalid");
}

function providerNetworkKey(item: Record<string, unknown>) {
  const labels = [item.name, item.network, item.networkName, item.network_name, item.operator]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (labels.includes("mtn")) return "mtn";
  if (labels.includes("airtel")) return "airtel";
  if (labels.includes("glo")) return "glo";
  if (labels.includes("9mobile") || labels.includes("etisalat")) return "9mobile";
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function startTopup(auth: WalletAuth, body: WalletRequest) {
  const pinCheck = await verifyTransactionPin(auth, body);
  if (!pinCheck.valid) throw new Error("invalid_transaction_pin");
  const amountKobo = positiveInteger(body.amount_kobo, "amount_kobo");
  const clientReference = safeReference(body.client_reference);
  const secretKey = requiredEnv("FLUTTERWAVE_SECRET_KEY");
  const { data: userResult, error: userError } = await auth.userClient.auth.getUser();
  if (userError || !userResult.user?.email) throw new Error("A verified account email is required to top up the wallet");
  const { data: transaction, error } = await auth.serviceClient.rpc("wallet_start_topup", {
    _organization_id: body.organization_id,
    _user_id: auth.userId,
    _client_reference: clientReference,
    _amount_kobo: amountKobo,
  });
  if (error) throw error;

  const baseUrl = requiredEnv("SUPABASE_URL").replace(/\/+$/, "");
  const response = await fetch("https://api.flutterwave.com/v3/payments", {
    method: "POST",
    headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      tx_ref: clientReference,
      amount: amountKobo / 100,
      currency: "NGN",
      redirect_url: `${baseUrl}/functions/v1/wallet-payment-return`,
      customer: {
        email: userResult.user.email,
        name: typeof userResult.user.user_metadata?.full_name === "string" ? userResult.user.user_metadata.full_name : undefined,
      },
      meta: { organization_id: body.organization_id, user_id: auth.userId, wallet_topup: true },
      customizations: { title: "Stallo wallet top-up", description: "Add funds to your business wallet" },
    }),
  });
  const envelope = await response.json() as { status?: string; message?: string; data?: { link?: string } };
  if (!response.ok || envelope.status !== "success" || !envelope.data?.link) {
    const { error: updateError } = await auth.serviceClient.from("wallet_transactions")
      .update({ status: "FAILED", provider_result: { failureReason: "Flutterwave checkout initialization failed" }, updated_at: new Date().toISOString(), completed_at: new Date().toISOString() })
      .eq("organization_id", body.organization_id)
      .eq("client_reference", clientReference)
      .eq("status", "PENDING");
    if (updateError) throw updateError;
    throw new Error(envelope.message || "Flutterwave could not initialize this wallet top-up");
  }
  return { transaction, checkout_url: envelope.data.link };
}

async function topupStatus(auth: WalletAuth, body: WalletRequest) {
  const reference = safeReference(body.provider_reference);
  const { data: pending, error } = await auth.serviceClient
    .from("wallet_transactions")
    .select("organization_id,client_reference,amount_kobo,status,created_at")
    .eq("organization_id", body.organization_id)
    .eq("client_reference", reference)
    .eq("entry_type", "TOP_UP")
    .maybeSingle();
  if (error) throw error;
  if (!pending) throw new Error("Wallet top-up was not found");
  const receiptTransaction = {
    client_reference: pending.client_reference,
    amount_kobo: Number(pending.amount_kobo),
    created_at: pending.created_at,
  };
  if (pending.status === "SUCCEEDED") return { status: "SUCCEEDED", transaction: receiptTransaction };
  if (pending.status !== "PENDING") return { status: pending.status };

  const secretKey = requiredEnv("FLUTTERWAVE_SECRET_KEY");
  const listUrl = new URL("https://api.flutterwave.com/v3/transactions");
  listUrl.searchParams.set("tx_ref", reference);
  const listed = await providerJson(await fetch(listUrl, { headers: { Authorization: `Bearer ${secretKey}` } }));
  const matches = Array.isArray(listed.data) ? listed.data.filter((item: Record<string, unknown>) =>
    item.tx_ref === reference && typeof item.id === "number" && String(item.status).toLowerCase() === "successful"
  ) : [];
  if (!matches.length) return { status: "PENDING" };
  if (matches.length !== 1) throw new Error("Multiple successful Flutterwave payments matched this top-up");
  const verified = await providerJson(await fetch(`https://api.flutterwave.com/v3/transactions/${matches[0].id}/verify`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  }));
  const payment = verified.data as Record<string, unknown>;
  if (
    String(payment.status).toLowerCase() !== "successful" ||
    payment.tx_ref !== reference ||
    String(payment.currency).toUpperCase() !== "NGN" ||
    Math.round(Number(payment.amount) * 100) !== Number(pending.amount_kobo)
  ) return { status: "PENDING" };

  const { data: applied, error: applyError } = await auth.serviceClient.rpc("wallet_apply_verified_topup", {
    _organization_id: body.organization_id,
    _client_reference: reference,
    _provider_transaction_id: String(payment.id),
    _verified_amount_kobo: Number(pending.amount_kobo),
    _provider_result: { status: "successful", currency: "NGN" },
  });
  if (applyError) throw applyError;
  const appliedTransaction = typeof applied === "object" && applied !== null && !Array.isArray(applied)
    ? applied as Record<string, unknown>
    : {};
  return { status: "SUCCEEDED", transaction: { ...appliedTransaction, ...receiptTransaction } };
}

async function verifyBill(body: WalletRequest) {
  const service = validateService(body.service);
  if (service !== "CABLE_TV" && service !== "ELECTRICITY") throw new Error("Only cable TV and electricity require verification");
  const recipient = requiredString(body.recipient, "recipient");
  const productId = requiredString(body.product_id, "product_id");
  const path = service === "CABLE_TV" ? "/cabletv/verify" : "/electricity/verify";
  const payload = service === "CABLE_TV"
    ? { smartcard: recipient, planId: productId }
    : { meterNumber: recipient, planId: productId, meterType: body.meter_type ?? "prepaid" };
  return plustiveRequest(path, { method: "POST", body: JSON.stringify(payload) });
}

async function verifyTransactionPin(auth: WalletAuth, body: WalletRequest) {
  const pin = requiredString(body.transaction_pin, "transaction_pin");
  if (!/^\d{4}$/.test(pin)) return { valid: false };
  const { data, error } = await auth.serviceClient.rpc("wallet_verify_transaction_pin", {
    _user_id: auth.userId,
    _pin: pin,
  });
  if (error) throw error;
  return { valid: data === true };
}

async function purchase(auth: WalletAuth, body: WalletRequest) {
  const service = validateService(body.service);
  requiredRenderProxyUrl();
  requiredEnv("WALLET_PROXY_SHARED_SECRET");
  const pinCheck = await verifyTransactionPin(auth, body);
  if (!pinCheck.valid) throw new Error("invalid_transaction_pin");
  const reference = safeReference(body.client_reference);
  const productId = body.product_id ? requiredString(body.product_id, "product_id") : undefined;
  const recipient = body.recipient ? requiredString(body.recipient, "recipient") : undefined;
  let amountKobo: number;
  let providerPath: string;
  let providerBody: Record<string, unknown>;
  const customer: Record<string, unknown> = {};

  if (service === "AIRTIME") {
    amountKobo = positiveInteger(body.amount_kobo, "amount_kobo");
    if (amountKobo % 100 !== 0) throw new Error("Airtime amount must be in whole naira");
    if (amountKobo < 5000) throw new Error("Airtime amount must be at least ₦50");
    providerPath = "/airtime";
    providerBody = { networkId: await resolveAirtimeNetworkId(requiredString(body.network_id, "network_id")), phone: validPhone(recipient), amount: amountKobo / 100 };
    customer.phone = recipient;
  } else if (service === "DATA") {
    const plan = await getPlan(productId);
    amountKobo = positiveInteger(plan.price, "plan price");
    providerPath = "/data";
    providerBody = { planId: productId, phone: validPhone(recipient) };
    customer.phone = recipient;
  } else if (service === "CABLE_TV") {
    const plan = await getCablePlan(productId);
    amountKobo = positiveInteger(plan.price, "plan price");
    providerPath = "/cabletv";
    providerBody = { planId: productId, smartcard: requiredString(recipient, "smartcard") };
    customer.smartcard = recipient;
  } else {
    amountKobo = positiveInteger(body.amount_kobo, "amount_kobo");
    providerPath = "/electricity";
    providerBody = {
      planId: requiredString(productId, "plan_id"),
      meterNumber: requiredString(recipient, "meter_number"),
      amountKobo,
      meterType: body.meter_type ?? "prepaid",
    };
    customer.meterNumber = recipient;
  }

  const { data: reserved, error: reserveError } = await auth.serviceClient.rpc("wallet_reserve_purchase", {
    _organization_id: body.organization_id,
    _user_id: auth.userId,
    _client_reference: reference,
    _service: service,
    _amount_kobo: amountKobo,
    _recipient: { ...customer, ...(productId ? { product_id: productId } : {}) },
  });
  if (reserveError) throw reserveError;
  if (reserved.status === "SUCCEEDED" || reserved.status === "FAILED") return { transaction: reserved };

  providerBody.clientReference = reference;
  try {
    const result = await plustiveRequest(providerPath, { method: "POST", body: JSON.stringify(providerBody) }) as Record<string, unknown>;
    const providerStatus = String(result.status ?? "").toLowerCase();
    const status = providerStatus === "success" ? "SUCCEEDED" : providerStatus === "failed" ? "FAILED" : "PROCESSING";
    const { data: settled, error: settleError } = await auth.serviceClient.rpc("wallet_settle_purchase", {
      _organization_id: body.organization_id,
      _client_reference: reference,
      _status: status,
      _provider_reference: typeof result.reference === "string" ? result.reference : null,
      _provider_result: sanitizeProviderResult(result),
    });
    if (settleError) throw settleError;
    return { transaction: settled };
  } catch (error) {
    console.error("Plustive purchase needs transaction-status reconciliation:", error);
    if (error instanceof ProviderHttpError && error.status < 500) {
      const { data: failed, error: settleError } = await auth.serviceClient.rpc("wallet_settle_purchase", {
        _organization_id: body.organization_id,
        _client_reference: reference,
        _status: "FAILED",
        _provider_reference: null,
        _provider_result: { failureReason: "Provider rejected the purchase" },
      });
      if (settleError) throw settleError;
      return { transaction: failed };
    }
    const { data: pending, error: pendingError } = await auth.serviceClient.rpc("wallet_settle_purchase", {
      _organization_id: body.organization_id,
      _client_reference: reference,
      _status: "PROCESSING",
      _provider_reference: null,
      _provider_result: { last_error: "upstream_response_uncertain" },
    });
    if (pendingError) throw pendingError;
    return { transaction: pending, needs_reconciliation: true };
  }
}

async function transactionStatus(auth: WalletAuth, body: WalletRequest) {
  const reference = safeReference(body.provider_reference);
  const { data: current, error } = await auth.serviceClient
    .from("wallet_transactions")
    .select("client_reference,status,entry_type,amount_kobo,provider_reference")
    .eq("organization_id", body.organization_id)
    .eq("client_reference", reference)
    .eq("entry_type", "VTU_PURCHASE")
    .maybeSingle();
  if (error) throw error;
  if (!current) throw new Error("Wallet transaction was not found");
  if (current.status !== "PROCESSING") return { transaction: current };

  const result = await plustiveRequest(`/transactions/${encodeURIComponent(reference)}`, { method: "GET" }) as Record<string, unknown>;
  const state = String(result.status ?? "").toLowerCase();
  const status = state === "success" ? "SUCCEEDED" : state === "failed" ? "FAILED" : "PROCESSING";
  const { data: settled, error: settleError } = await auth.serviceClient.rpc("wallet_settle_purchase", {
    _organization_id: body.organization_id,
    _client_reference: reference,
    _status: status,
    _provider_reference: typeof result.reference === "string" ? result.reference : current.provider_reference,
    _provider_result: sanitizeProviderResult(result),
  });
  if (settleError) throw settleError;
  return { transaction: settled };
}

async function getPlan(productId?: string) {
  const id = requiredString(productId, "plan_id");
  const result = await plustiveRequest("/plans?service=data", { method: "GET" });
  const plans = providerCatalogItems(result);
  const plan = plans.find((item) => providerProductId(item) === id);
  if (!plan) throw new Error("The selected data plan is no longer available");
  return plan as Record<string, unknown>;
}

async function getCablePlan(productId?: string) {
  const id = requiredString(productId, "plan_id");
  const result = await plustiveRequest("/cabletv/products", { method: "GET" });
  const plans = providerCatalogItems(result);
  const plan = plans.find((item) => providerProductId(item) === id);
  if (!plan) throw new Error("The selected cable TV plan is no longer available");
  return plan as Record<string, unknown>;
}

function providerCatalogItems(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) throw new Error("The provider catalog response is invalid");

  for (const key of ["data", "items", "results", "products", "plans", "billers", "providers", "networks", "result", "response", "payload"]) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate.filter(isRecord);
    if (isRecord(candidate)) {
      const nested = providerCatalogItemsOrNull(candidate);
      if (nested) return nested;
    }
  }
  throw new Error("The provider catalog response did not contain a product list");
}

function providerCatalogItemsOrNull(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return null;
  for (const key of ["data", "items", "results", "products", "plans", "billers", "providers", "networks", "result", "response", "payload"]) {
    const nested = providerCatalogItemsOrNull(value[key]);
    if (nested) return nested;
  }
  return null;
}

function providerProductId(item: Record<string, unknown>) {
  const id = item.planId ?? item.plan_id ?? item.id ?? item.productId ?? item.product_id ?? item.productCode ?? item.product_code ?? item.code;
  return id === undefined || id === null ? null : String(id);
}

async function plustiveRequest(path: string, init: RequestInit) {
  const proxyUrl = requiredRenderProxyUrl();
  const proxySecret = requiredEnv("WALLET_PROXY_SHARED_SECRET");
  const method = init.method ?? "GET";
  const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
  const response = await fetch(proxyUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${proxySecret}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      method,
      path,
      ...(requestBody === undefined ? {} : { body: requestBody }),
    }),
  });
  return providerJson(response);
}

function requiredRenderProxyUrl() {
  const rawUrl = requiredEnv("WALLET_RENDER_PROXY_URL");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("WALLET_RENDER_PROXY_URL must be a valid HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/internal/plustive" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error("WALLET_RENDER_PROXY_URL must be the HTTPS Render /internal/plustive endpoint");
  }
  return url.toString();
}

async function providerJson(response: Response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = providerErrorMessage(data, response.status);
    throw new ProviderHttpError(detail, response.status);
  }
  return data;
}

function providerErrorMessage(data: unknown, status: number) {
  if (!data || typeof data !== "object") return `Plustive request failed (${status})`;
  const record = data as Record<string, unknown>;
  const errors = Array.isArray(record.errors) ? record.errors : [];
  const providerError = errors.find((item): item is Record<string, unknown> =>
    Boolean(item && typeof item === "object")
  );
  const reason = typeof providerError?.reason === "string" ? providerError.reason : null;
  const detail = typeof record.detail === "string"
    ? record.detail
    : typeof record.message === "string"
    ? record.message
    : typeof record.title === "string"
    ? record.title
    : reason;
  if (reason === "ip.not_configured") {
    return "Plustive is rejecting the request because the Render service's outbound IP range is not configured in its allowlist.";
  }
  if (status === 403) {
    return detail
      ? `Plustive denied this request (403): ${detail}. The service may need activation for this API key, or the backend egress IP may need allowlisting.`
      : "Plustive denied this request (403). The service may need activation for this API key, or the backend egress IP may need allowlisting.";
  }
  if (!detail) return `Plustive request failed (${status})`;
  return reason && !detail.includes(reason) ? `${detail} (${reason})` : `${detail} (${status})`;
}

class ProviderHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

function sanitizeProviderResult(result: Record<string, unknown>) {
  const allowed = ["status", "reference", "providerReference", "priceCharged", "token", "failureReason", "customerName", "customerAddress", "utilityReceipt", "idempotentReplay"];
  return Object.fromEntries(allowed.filter((key) => key in result).map((key) => [key, result[key]]));
}
function requiredEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}
function validateService(service?: Service): Service {
  if (!service || !services.includes(service)) throw new Error("Unsupported wallet service");
  return service;
}
function safeReference(value?: string) {
  if (!value || !/^[A-Za-z0-9_-]{16,110}$/.test(value)) throw new Error("Invalid transaction reference");
  return value;
}
function requiredString(value: string | undefined, label: string) {
  if (!value || !value.trim() || value.length > 200) throw new Error(`Invalid ${label}`);
  return value.trim();
}
function positiveInteger(value: number | undefined, label: string) {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) throw new Error(`Invalid ${label}`);
  return Number(value);
}
function validPhone(value: string | undefined) {
  const phone = requiredString(value, "phone number").replace(/[\s()+-]/g, "");
  const normalized = phone.startsWith("234") ? `0${phone.slice(3)}` : phone;
  if (!/^0\d{10}$/.test(normalized)) throw new Error("Enter a valid 11-digit Nigerian phone number");
  return normalized;
}
function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
