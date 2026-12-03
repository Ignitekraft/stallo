import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

interface StorefrontRecord {
  id: string;
  organization_id: string;
  slug: string;
  store_name: string;
  store_type?: "products" | "services" | "combined";
  contact_whatsapp: string | null;
  is_published: boolean;
  template_key: string;
  theme: Record<string, unknown>;
  content: Record<string, unknown>;
  checkout_modes: string[];
  pickup_enabled: boolean;
  local_delivery_enabled: boolean;
  delivery_instructions: string | null;
  inventory_branch: string | null;
  custom_domain: string | null;
  custom_domain_verified: boolean;
  custom_domain_verification_token: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceKey) throw new Error("Missing Supabase environment variables");
    const serviceClient = createClient(url, serviceKey);

    if (req.method === "GET") {
      const requestUrl = new URL(req.url);
      if (requestUrl.searchParams.get("config") === "1") {
        return json({ domain_root: domainRoot() });
      }
      const host = requestUrl.searchParams.get("host") ?? req.headers.get("x-forwarded-host") ?? req.headers.get("host");
      if (!host) return json({ error: "store_not_found" }, 404);
      return json(await publicStore(serviceClient, host));
    }

    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const body = await req.json() as Record<string, unknown>;
    if (body.action === "verify-domain") {
      return json(await verifyCustomDomain(req, serviceClient, anonKey, url, body.storefront_id));
    }
    if (body.action === "request-booking") {
      return json(await requestServiceBooking(serviceClient, body));
    }
    if (body.action !== "submit-order") return json({ error: "unsupported_action" }, 400);
    const result = await submitOrder(serviceClient, body);
    return json(result);
  } catch (error) {
    console.error("Storefront request failed:", error);
    const status = error instanceof StorefrontHttpError ? error.status : 400;
    return json({ error: error instanceof Error ? error.message : "storefront_request_failed" }, status);
  }
});

async function publicStore(client: SupabaseClient, rawHost: string) {
  const host = rawHost.split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
  const root = domainRoot();
  let query = client.from("storefronts").select("*").eq("is_published", true);
  const subdomain = host.endsWith(`.${root}`) ? host.slice(0, -(root.length + 1)) : "";
  if (subdomain && !subdomain.includes(".")) {
    query = query.eq("slug", subdomain);
  } else {
    query = query.eq("custom_domain", host).eq("custom_domain_verified", true);
  }

  const { data: store, error } = await query.maybeSingle();
  if (error) throw error;
  if (!store) throw new StorefrontHttpError("store_not_found", 404);
  const record = store as StorefrontRecord;

  const [
    { data: settings, error: settingsError },
    { data: products, error: productsError },
    { data: services, error: servicesError },
  ] = await Promise.all([
    client.from("organization_settings")
      .select("business_name,logo_url,currency,currency_symbol")
      .eq("organization_id", record.organization_id)
      .maybeSingle(),
    client.from("products")
      .select("id,name,description,category,variation,image_url,base_price")
      .eq("organization_id", record.organization_id)
      .order("name")
      .limit(250),
    client.from("services")
      .select("id,name,description,price,duration_minutes,service_categories(name)")
      .eq("organization_id", record.organization_id)
      .eq("active", true)
      .order("name")
      .limit(250),
  ]);
  if (settingsError) throw settingsError;
  if (productsError) throw productsError;
  if (servicesError) throw servicesError;
  const storeType = record.store_type ?? "products";
  const ids = (products ?? []).map((product) => product.id);
  const inventoryByProduct = new Map<string, number>();
  if (ids.length) {
    let inventoryQuery = client.from("inventory")
      .select("product_id,current_stock,branch_name")
      .eq("organization_id", record.organization_id)
      .in("product_id", ids);
    if (record.inventory_branch) inventoryQuery = inventoryQuery.eq("branch_name", record.inventory_branch);
    const { data: inventory, error: inventoryError } = await inventoryQuery;
    if (inventoryError) throw inventoryError;
    for (const row of inventory ?? []) {
      inventoryByProduct.set(row.product_id, (inventoryByProduct.get(row.product_id) ?? 0) + Number(row.current_stock ?? 0));
    }
  }

  return {
    store: {
      id: record.id,
      slug: record.slug,
      store_name: record.store_name,
      store_type: storeType,
      contact_whatsapp: record.contact_whatsapp,
      template_key: record.template_key,
      theme: record.theme,
      content: record.content,
      checkout_modes: record.checkout_modes,
      pickup_enabled: record.pickup_enabled,
      local_delivery_enabled: record.local_delivery_enabled,
      delivery_instructions: record.delivery_instructions,
      currency_symbol: settings?.currency_symbol || "₦",
      currency: settings?.currency || "NGN",
      business_name: settings?.business_name || record.store_name,
      logo_url: settings?.logo_url ?? null,
    },
    products: (storeType === "services" ? [] : (products ?? []).map((product) => ({
      ...product,
      stock_available: (inventoryByProduct.get(product.id) ?? 0) > 0,
    })).filter((product) => product.stock_available)),
    services: (storeType === "products" ? [] : (services ?? []).map((service) => ({
      ...service,
      category: Array.isArray(service.service_categories)
        ? service.service_categories[0]?.name ?? null
        : service.service_categories?.name ?? null,
    }))),
    domain_root: root,
  };
}

async function requestServiceBooking(client: SupabaseClient, body: Record<string, unknown>) {
  const slug = requiredString(body.slug, "slug", 60).toLowerCase();
  const { data: store, error: storeError } = await client.from("storefronts")
    .select("store_type")
    .eq("slug", slug)
    .eq("is_published", true)
    .maybeSingle();
  if (storeError) throw storeError;
  if (!store || (store.store_type ?? "products") === "products") {
    throw new StorefrontHttpError("service_bookings_unavailable", 404);
  }
  const serviceId = requiredString(body.service_id, "service_id", 64);
  const customerName = requiredString(body.customer_name, "customer_name", 120);
  const customerEmail = requiredString(body.customer_email, "customer_email", 254).toLowerCase();
  const customerPhone = optionalString(body.customer_phone, 40);
  const customerNote = optionalString(body.customer_note, 500);
  const scheduledAtValue = requiredString(body.scheduled_at, "scheduled_at", 40);
  const idempotencyKey = requiredString(body.idempotency_key, "idempotency_key", 100);
  const scheduledAt = new Date(scheduledAtValue);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    throw new StorefrontHttpError("invalid_customer_email", 400);
  }
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) {
    throw new StorefrontHttpError("invalid_idempotency_key", 400);
  }
  if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
    throw new StorefrontHttpError("booking_time_must_be_in_the_future", 400);
  }

  const { data, error } = await client.rpc("create_storefront_service_booking", {
    _store_slug: slug,
    _service_id: serviceId,
    _customer_name: customerName,
    _customer_email: customerEmail,
    _customer_phone: customerPhone,
    _scheduled_at: scheduledAt.toISOString(),
    _customer_note: customerNote,
    _idempotency_key: idempotencyKey,
  });
  if (error) throw new StorefrontHttpError(error.message, 400);
  const booking = data as { booking_id: string; reference_id: string; scheduled_at: string };
  return {
    status: "BOOKING_REQUEST_RECEIVED",
    booking_id: booking.booking_id,
    reference_id: booking.reference_id,
    scheduled_at: booking.scheduled_at,
    message: "Your request is awaiting confirmation from the store. No payment has been taken.",
  };
}

async function submitOrder(client: SupabaseClient, body: Record<string, unknown>) {
  const slug = requiredString(body.slug, "slug", 60).toLowerCase();
  const checkoutMode = requiredString(body.checkout_mode, "checkout_mode", 30);
  const fulfillment = requiredString(body.fulfillment_method, "fulfillment_method", 30);
  const customerName = requiredString(body.customer_name, "customer_name", 120);
  const customerEmail = requiredString(body.customer_email, "customer_email", 254).toLowerCase();
  const customerPhone = optionalString(body.customer_phone, 40);
  const address = optionalString(body.delivery_address, 500);
  const note = optionalString(body.customer_note, 500);
  const idempotencyKey = requiredString(body.idempotency_key, "idempotency_key", 100);
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) throw new StorefrontHttpError("invalid_idempotency_key", 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) throw new StorefrontHttpError("invalid_customer_email", 400);
  if (checkoutMode !== "ORDER_REQUEST") {
    throw new StorefrontHttpError("unsupported_checkout_mode", 400);
  }
  if (fulfillment !== "PICKUP" && fulfillment !== "LOCAL_DELIVERY") {
    throw new StorefrontHttpError("unsupported_fulfillment_method", 400);
  }
  if (fulfillment === "LOCAL_DELIVERY" && !address) throw new StorefrontHttpError("delivery_address_required", 400);
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 40) {
    throw new StorefrontHttpError("invalid_cart", 400);
  }
  const items = body.items.map((item) => {
    if (!isRecord(item) || typeof item.product_id !== "string" || !Number.isInteger(item.quantity)) {
      throw new StorefrontHttpError("invalid_cart_item", 400);
    }
    return { product_id: item.product_id, quantity: Number(item.quantity) };
  });

  const { data, error } = await client.rpc("create_storefront_order", {
    _store_slug: slug,
    _customer_name: customerName,
    _customer_email: customerEmail,
    _customer_phone: customerPhone,
    _checkout_mode: checkoutMode,
    _fulfillment_method: fulfillment,
    _delivery_address: address,
    _customer_note: note,
    _idempotency_key: idempotencyKey,
    _items: items,
  });
  if (error) throw new StorefrontHttpError(error.message, 400);
  const order = data as { order_id: string; reference_id: string; total_amount: number; existing: boolean };
  return { status: "ORDER_RECEIVED", reference_id: order.reference_id, order_id: order.order_id };
}

async function verifyCustomDomain(
  req: Request,
  serviceClient: SupabaseClient,
  anonKey: string,
  supabaseUrl: string,
  storefrontId: unknown,
) {
  const id = requiredString(storefrontId, "storefront_id", 64);
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) throw new StorefrontHttpError("unauthenticated", 401);
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) throw new StorefrontHttpError("unauthenticated", 401);
  const { data: store, error: storeError } = await userClient.from("storefronts")
    .select("id,custom_domain,custom_domain_verification_token")
    .eq("id", id)
    .maybeSingle();
  if (storeError) throw storeError;
  if (!store?.custom_domain) throw new StorefrontHttpError("custom_domain_not_set", 400);

  const recordName = `_tapkobo-store.${store.custom_domain}`;
  const dnsResponse = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(recordName)}&type=TXT`,
    { headers: { Accept: "application/dns-json" } },
  );
  if (!dnsResponse.ok) throw new StorefrontHttpError("dns_verification_unavailable", 502);
  const dns = await dnsResponse.json() as { Answer?: Array<{ data?: string }> };
  const tokenPresent = (dns.Answer ?? []).some((answer) =>
    String(answer.data ?? "").replaceAll('"', "").includes(store.custom_domain_verification_token)
  );
  if (!tokenPresent) {
    return { verified: false, record: { type: "TXT", name: recordName, value: store.custom_domain_verification_token } };
  }

  const { error: updateError } = await serviceClient.from("storefronts")
    .update({ custom_domain_verified: true })
    .eq("id", id)
    .eq("custom_domain", store.custom_domain);
  if (updateError) throw updateError;
  return { verified: true, custom_domain: store.custom_domain };
}

function domainRoot() {
  const root = (Deno.env.get("STORE_ROOT_DOMAIN") ?? "ignitekraft.com")
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  if (!root || root.length > 253 || !root.split(".").every((label) =>
    label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  )) {
    throw new Error("STORE_ROOT_DOMAIN must be a valid domain name");
  }
  return root;
}

function requiredString(value: unknown, label: string, maxLength: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new StorefrontHttpError(`invalid_${label}`, 400);
  }
  return value.trim();
}

function optionalString(value: unknown, maxLength: number) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > maxLength) throw new StorefrontHttpError("invalid_optional_field", 400);
  return value.trim() || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

class StorefrontHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "StorefrontHttpError";
  }
}
