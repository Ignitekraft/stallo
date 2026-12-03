import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.47.0";
import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-signature, x-tapkobo-signature, x-stallo-signature",
  "Access-Control-Allow-Methods": "POST, GET, PATCH, DELETE, OPTIONS",
};

interface WebsiteIntegration {
  id: string;
  organization_id: string;
  website_name: string;
  website_url: string;
  api_base_url: string;
  api_key: string;
  webhook_secret: string;
  sync_products: boolean;
  sync_orders: boolean;
  product_sync_direction: "tapkobo_to_website" | "website_to_tapkobo" | "bidirectional";
  inventory_deduction_branches?: string[] | null;
  status: "active" | "inactive" | "error";
  last_sync: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface SyncEvent {
  type: "product_created" | "product_updated" | "product_deleted" | "order_created" | "stock_updated";
  source: "tapkobo" | "website";
  data: Record<string, any>;
  timestamp: string;
}

function normalizeWebsiteName(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesWebsiteName(rawValue: unknown, candidate: unknown): boolean {
  const normalizedValue = normalizeWebsiteName(rawValue);
  const normalizedCandidate = normalizeWebsiteName(candidate);

  if (!normalizedValue || !normalizedCandidate) return false;
  if (normalizedValue === normalizedCandidate) return true;

  return normalizedValue.includes(normalizedCandidate) || normalizedCandidate.includes(normalizedValue);
}

function normalizeInventoryBranchName(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();
  if (raw === "__ALL__" || lower === "global (all branches)" || lower === "global") {
    return "__ALL__";
  }

  return raw;
}

function normalizeInventoryBranchSelection(branches: unknown): string[] {
  const source = Array.isArray(branches)
    ? branches
    : typeof branches === "string"
      ? branches.split(",")
      : [];

  return Array.from(new Map(
    source
      .map(normalizeInventoryBranchName)
      .filter((branch): branch is string => !!branch)
      .filter((branch) => branch === "__ALL__" || isRealInventoryBranch(branch))
      .map((branch) => [branch.toLowerCase(), branch] as const)
  ).values());
}

function isRealInventoryBranch(branchName: unknown): boolean {
  const normalized = normalizeInventoryBranchName(branchName);
  if (!normalized || normalized === "__ALL__") return false;
  return !["website", "shop", "store"].includes(normalized.toLowerCase());
}

function resolveDeductionBranches(configured: unknown, realBranchNames: string[]): { mode: "all" | "specific"; branches: string[] } {
  const selected = normalizeInventoryBranchSelection(configured);
  const specific = selected.filter((branch) => branch !== "__ALL__" && isRealInventoryBranch(branch));

  if (specific.length > 0) {
    return { mode: "specific", branches: specific };
  }

  return { mode: "all", branches: realBranchNames.filter(isRealInventoryBranch) };
}

function stockFromInventoryRows(rows: Array<{ branch_name?: string | null; current_stock?: number | null }> | null | undefined, deduction: { mode: "all" | "specific"; branches: string[] }): number {
  const realRows = (rows ?? []).filter((row) => isRealInventoryBranch(row.branch_name));
  const matched = deduction.mode === "all"
    ? realRows
    : realRows.filter((row) => matchesSelectedBranch(row.branch_name, deduction.branches));

  return matched.reduce((total, row) => total + Number(row?.current_stock ?? 0), 0);
}

function matchesSelectedBranch(branchName: unknown, selectedBranches: string[]): boolean {
  const normalizedBranch = normalizeInventoryBranchName(branchName);
  if (!normalizedBranch) return false;

  if (selectedBranches.includes("__ALL__")) return true;

  return selectedBranches.some((selected) => selected.toLowerCase() === normalizedBranch.toLowerCase());
}

function calculateInventoryReductionByBranch<T extends { id?: string | number | null; branch_name?: string | null; current_stock?: number | null }>(
  rows: T[] | null | undefined,
  selectedBranches: string[] = [],
  quantity: number
): {
  remaining: number;
  deductions: Array<{ id: string | number | null; branch_name: string; current_stock: number; deducted: number; new_stock: number }>;
} {
  const realRows = (rows ?? []).filter((row) => isRealInventoryBranch(row.branch_name));
  const normalizedBranches = Array.from(new Map(
    selectedBranches
      .map(normalizeInventoryBranchName)
      .filter((branch): branch is string => !!branch)
      .filter((branch) => isRealInventoryBranch(branch))
      .map((branch) => [branch.toLowerCase(), branch] as const)
  ).values());

  const targetBranches = normalizedBranches.length > 0
    ? normalizedBranches
    : realRows
      .map((row) => normalizeInventoryBranchName(row.branch_name))
      .filter((branch): branch is string => !!branch && branch !== "__ALL__");

  let remaining = Number.isFinite(Number(quantity)) ? Number(quantity) : 0;
  const deductions: Array<{ id: string | number | null; branch_name: string; current_stock: number; deducted: number; new_stock: number }> = [];

  for (const branchName of targetBranches) {
    if (remaining <= 0) break;

    const row = realRows.find((candidate) => matchesSelectedBranch(candidate?.branch_name, [branchName]));
    if (!row) continue;

    const available = Math.max(0, Number(row.current_stock ?? 0));
    const deducted = Math.min(remaining, available);
    if (deducted <= 0) continue;

    deductions.push({
      id: row.id ?? null,
      branch_name: normalizeInventoryBranchName(row.branch_name) ?? String(row.branch_name ?? ""),
      current_stock: available,
      deducted,
      new_stock: Math.max(0, available - deducted),
    });
    remaining -= deducted;
  }

  return { remaining, deductions };
}

function extractWebsiteOrderId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;

  const record = payload as Record<string, any>;
  const candidates = [
    record.id,
    record.order_id,
    record.reference_id,
    record.order?.id,
    record.order?.order_id,
    record.order?.reference_id,
    record.data?.id,
    record.data?.order_id,
    record.data?.reference_id,
    record.data?.order?.id,
    record.data?.order?.order_id,
    record.data?.order?.reference_id,
  ];

  for (const value of candidates) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }

  return null;
}

function isUuid(value: string | null | undefined): boolean {
  return !!value && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(value);
}

async function signHmacHex(secret: string, rawBody: string): Promise<string> {
  const message = new TextEncoder().encode(rawBody);
  const subtle = globalThis.crypto?.subtle;

  if (subtle && typeof subtle.importKey === "function") {
    try {
      const key = await subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const signature = await subtle.sign("HMAC", key, message);
      return Array.from(new Uint8Array(signature)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    } catch {
      // Fall back for runtimes with a partial crypto implementation.
    }
  }

  try {
    const { createHmac } = await import("node:crypto");
    return createHmac("sha256", secret).update(rawBody).digest("hex");
  } catch {
    throw new Error("No supported HMAC implementation available in this runtime");
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const url = new URL(req.url);
    const segments = url.pathname.split("/").filter(Boolean);
    const functionIndex = segments.indexOf("website-integration");
    const routeSegments = functionIndex >= 0 ? segments.slice(functionIndex + 1) : segments;
    const routePath = routeSegments.length ? `/${routeSegments.join("/")}` : "/";
    const method = req.method;

    if (routePath === "/push" && method === "POST") {
      const body = await req.json();
      return await handleDashPosPush(req, supabase, body);
    }

    // POST /website-integration/webhook - Receive webhook from website
    if (routePath === "/webhook" && method === "POST") {
      const rawBody = await req.text();
      let body: any;
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers: corsHeaders });
      }

      const signature = req.headers.get("x-webhook-signature");
      const eventType = body.type;
      const websiteName = body?.website ?? body?.website_name ?? body?.name ?? "";

      const matchQuery = `website_name.ilike.%${String(websiteName || "")}%, website_url.ilike.%${String(websiteName || "")}%`;
      const { data: integrations, error: integrationError } = await supabase
        .from("website_integrations")
        .select("*")
        .or(matchQuery)
        .limit(20);

      const integration = (integrations ?? []).find((candidate: any) => {
        return matchesWebsiteName(websiteName, candidate?.website_name)
          || matchesWebsiteName(websiteName, candidate?.website_url)
          || matchesWebsiteName(candidate?.website_name, websiteName)
          || matchesWebsiteName(candidate?.website_url, websiteName);
      }) ?? null;

      if (integrationError || !integration) {
        return new Response(
          JSON.stringify({ error: "Integration not found" }),
          { status: 404, headers: corsHeaders }
        );
      }

      const calculatedSignature = await signHmacHex(integration.webhook_secret, rawBody);

      if (signature !== calculatedSignature) {
        return new Response(
          JSON.stringify({ error: "Invalid signature" }),
          { status: 401, headers: corsHeaders }
        );
      }

      // Process webhook based on event type
      if (eventType === "order.created" || eventType === "order.updated") {
        return await handleOrderSync(supabase, body, integration);
      } else if (eventType === "order.deleted") {
        return await handleOrderDeleteSync(supabase, body, integration);
      } else if (eventType === "product.updated" || eventType === "product.created") {
        return await handleProductSync(supabase, body, integration);
      } else if (eventType === "product.inventory.updated") {
        return await handleStockSync(supabase, body, integration);
      }

      return new Response(
        JSON.stringify({ success: true }),
        { status: 200, headers: corsHeaders }
      );
    }

    // GET /website-integration/status/:integrationId - Check integration status
    if (routePath.startsWith("/status/") && method === "GET") {
      const integrationId = routePath.split("/").pop();
      const { data: integration, error } = await supabase
        .from("website_integrations")
        .select("*")
        .eq("id", integrationId)
        .single();

      if (error) {
        return new Response(
          JSON.stringify({ error: "Integration not found" }),
          { status: 404, headers: corsHeaders }
        );
      }

      const authorization = await authorizeOrganizationMember(req, integration.organization_id);
      if (!authorization.ok) {
        return new Response(JSON.stringify({ error: authorization.error }), {
          status: authorization.status,
          headers: corsHeaders,
        });
      }

      const safeIntegration = { ...integration };
      delete safeIntegration.api_key;
      delete safeIntegration.webhook_secret;
      return new Response(JSON.stringify(safeIntegration), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // POST /website-integration/sync/:integrationId - Manually trigger sync
    if (routePath.startsWith("/sync/") && method === "POST") {
      const integrationId = routePath.split("/").pop();
      const { data: integration, error } = await supabase
        .from("website_integrations")
        .select("*")
        .eq("id", integrationId)
        .single();

      if (error || !integration) {
        return new Response(
          JSON.stringify({ error: "Integration not found" }),
          { status: 404, headers: corsHeaders }
        );
      }

      const authorization = await authorizeOrganizationMember(req, integration.organization_id);
      if (!authorization.ok) {
        return new Response(JSON.stringify({ error: authorization.error }), {
          status: authorization.status,
          headers: corsHeaders,
        });
      }

      // Trigger full sync
      const syncResult = await performFullSync(supabase, integration);

      return new Response(JSON.stringify(syncResult), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // POST /website-integration/sync-by-name - trigger sync by website name or url
    if (routePath === "/sync-by-name" && method === "POST") {
      const body = await req.json();
      const website = (body?.website || body?.website_name || body?.name || "").toString();

      if (!website || !body?.organizationId) {
        return new Response(JSON.stringify({ error: "Missing organizationId or website parameter" }), { status: 400, headers: corsHeaders });
      }
      const authorization = await authorizeOrganizationMember(req, body.organizationId);
      if (!authorization.ok) {
        return new Response(JSON.stringify({ error: authorization.error }), {
          status: authorization.status,
          headers: corsHeaders,
        });
      }

      // Try to find matching integrations by name or url (case-insensitive substring match)
      const filter = `website_name.ilike.%${website}% , website_url.ilike.%${website}%`;
      const { data: integrations, error } = await supabase
        .from("website_integrations")
        .select("*")
        .eq("organization_id", body.organizationId)
        .or(filter)
        .order("created_at", { ascending: false });

      if (error || !integrations || integrations.length === 0) {
        return new Response(JSON.stringify({ error: "Integration not found" }), { status: 404, headers: corsHeaders });
      }

      const results = [] as any[];
      for (const integ of integrations) {
        try {
          const r = await performFullSync(supabase, integ as WebsiteIntegration);
          results.push({ integration: integ.id, success: true, result: r });
        } catch (err: any) {
          results.push({ integration: integ.id, success: false, error: err?.message || String(err) });
        }
      }

      return new Response(JSON.stringify({ results }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // POST /website-integration/sync-product-by-name - sync a single product by name for debugging
    if (routePath === "/sync-product-by-name" && method === "POST") {
      const body = await req.json();
      const productName = (body?.name || body?.product_name || "").toString();
      const website = (body?.website || body?.website_name || "").toString();

      if (!productName || !body?.organizationId) {
        return new Response(JSON.stringify({ error: "Missing organizationId or product name" }), { status: 400, headers: corsHeaders });
      }
      const authorization = await authorizeOrganizationMember(req, body.organizationId);
      if (!authorization.ok) {
        return new Response(JSON.stringify({ error: authorization.error }), {
          status: authorization.status,
          headers: corsHeaders,
        });
      }

      // find integration by website if provided, otherwise pick first matching
      let integration: WebsiteIntegration | null = null;
      if (website) {
        const { data: integ } = await supabase.from("website_integrations").select("*").eq("organization_id", body.organizationId).or(`website_name.ilike.%${website}% , website_url.ilike.%${website}%`).limit(1).single();
        integration = (integ as any) || null;
      } else {
        const { data: integ } = await supabase.from("website_integrations").select("*").eq("organization_id", body.organizationId).limit(1).single();
        integration = (integ as any) || null;
      }

      if (!integration) return new Response(JSON.stringify({ error: "Integration not found" }), { status: 404, headers: corsHeaders });

      // find product in Stallo
      const { data: products } = await supabase
        .from("products")
        .select("id, sku, name, category, base_price, cost_price, image_url, inventory(current_stock)")
        .eq("organization_id", body.organizationId)
        .ilike("name", `%${productName}%`)
        .limit(10);

      if (!products || products.length === 0) {
        return new Response(JSON.stringify({ error: "Product not found" }), { status: 404, headers: corsHeaders });
      }

      // pick exact match if present
      const exact = products.find((p: any) => (p.name || "").toString().toLowerCase() === productName.toLowerCase()) || products[0];

      const inventory = Array.isArray(exact.inventory) ? exact.inventory : [];
      const stock = inventory.reduce((s: number, r: any) => s + Number(r?.current_stock ?? 0), 0);

      const payload = {
        id: exact.id,
        name: exact.name,
        sku: exact.sku,
        category: exact.category,
        price: Number(exact.base_price ?? 0),
        cost: Number(exact.cost_price ?? 0),
        image: exact.image_url,
        stock,
      };

      try {
        // try update
        const updateResponse = await buildSignedDashPosRequest(integration.api_base_url, `/api/integrations/tapkobo/products/${exact.id}`, integration.api_key, payload, "PATCH");
        const updateText = await updateResponse.text();
        if (updateResponse.ok) {
          return new Response(JSON.stringify({ success: true, action: "updated", product: exact.id, response: updateText }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        // try create
        const createResponse = await buildSignedDashPosRequest(integration.api_base_url, "/api/integrations/tapkobo/products", integration.api_key, payload, "POST");
        const createText = await createResponse.text();
        if (createResponse.ok) {
          return new Response(JSON.stringify({ success: true, action: "created", product: exact.id, response: createText }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        return new Response(JSON.stringify({ success: false, errors: { update: updateText, create: createText } }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err?.message || String(err) }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    return new Response(
      JSON.stringify({ error: "Not found" }),
      { status: 404, headers: corsHeaders }
    );
  } catch (error) {
    console.error("Error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: corsHeaders }
    );
  }
});

function isWebsiteLocalProductIdentifier(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized.startsWith("web_") || normalized.startsWith("website_") || normalized.startsWith("web-") || normalized.startsWith("website-");
}

async function resolveStalloProductForWebsiteItem(supabase: any, item: any) {
  const candidateValues = [
    item?.product_id,
    item?.productId,
    item?.externalId,
    item?.tapkoboId,
    item?.dashPosId,
    item?.tapkobo_id,
    item?._id,
    item?.id,
    item?.product?.id,
    item?.product?.product_id,
    item?.product?.productId,
    item?.product?.externalId,
    item?.product?.tapkoboId,
    item?.product?.dashPosId,
    item?.product?.tapkobo_id,
    item?.product?._id,
    item?.data?.id,
    item?.data?.product_id,
    item?.data?.productId,
    item?.data?.externalId,
    item?.responseObject?.id,
    item?.responseObject?.product_id,
    item?.responseObject?.productId,
    item?.responseObject?.externalId,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0).map((value) => value.trim());

  const uniqueCandidateValues = Array.from(new Set(candidateValues.filter((value) => !isWebsiteLocalProductIdentifier(value))));
  const extractedStalloIds = uniqueCandidateValues
    .flatMap((value) => {
      const match = value.match(/tapkobo_([0-9a-fA-F-]{8,})/);
      return match?.[1] ? [match[1], value] : [value];
    });

  const directIdsToQuery = Array.from(new Set(extractedStalloIds));

  if (directIdsToQuery.length > 0) {
    const { data: matchedById } = await supabase
      .from("products")
      .select("id, sku, name")
      .in("id", directIdsToQuery)
      .limit(50);

    if (matchedById && matchedById.length > 0) {
      return matchedById[0];
    }
  }

  const skuCandidates = [
    item?.sku,
    item?.product_sku,
    item?.product?.sku,
    item?.data?.sku,
    item?.product?.product_sku,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim())
    .filter((value) => !isWebsiteLocalProductIdentifier(value));

  if (skuCandidates.length > 0) {
    const { data: matchedBySku } = await supabase
      .from("products")
      .select("id, sku, name")
      .in("sku", Array.from(new Set(skuCandidates)))
      .limit(50);

    if (matchedBySku && matchedBySku.length > 0) {
      return matchedBySku[0];
    }
  }

  const nameCandidates = [
    item?.name,
    item?.product_name,
    item?.product?.name,
    item?.data?.name,
    item?.product?.product_name,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0).map((value) => value.trim());

  for (const nameCandidate of Array.from(new Set(nameCandidates))) {
    const normalizedName = nameCandidate.trim();
    if (!normalizedName) continue;

    const { data: matchedByName } = await supabase
      .from("products")
      .select("id, sku, name")
      .ilike("name", normalizedName)
      .limit(20);

    if (matchedByName && matchedByName.length > 0) {
      return matchedByName[0];
    }
  }

  return null;
}

async function handleOrderSync(supabase: any, webhookData: any, integration: WebsiteIntegration) {
  try {
    const { order } = webhookData;
    const payload = order ?? webhookData ?? {};
    const websiteOrderId = String(extractWebsiteOrderId(webhookData) ?? order?.id ?? webhookData?.id ?? webhookData?.order_id ?? "");
    const orderReferenceId = String(order?.reference_id ?? extractWebsiteOrderId(webhookData) ?? websiteOrderId);
    // A merchant website's payment status is not independent payment verification.
    const isPaidOrder = false;

    let existingOrder: { id: string; updated_at: string | null; status: string | null } | null = null;
    if (orderReferenceId) {
      const { data } = await supabase.from("orders").select("id, updated_at, status").eq("reference_id", orderReferenceId).maybeSingle();
      existingOrder = data ?? null;
    }

    const rawOrderItems = Array.isArray(webhookData?.items)
      ? webhookData.items
      : Array.isArray(order?.items)
        ? order.items
        : Array.isArray(webhookData?.order?.items)
          ? webhookData.order.items
          : Array.isArray(webhookData?.data?.order?.items)
            ? webhookData.data.order.items
            : Array.isArray(webhookData?.data?.items)
              ? webhookData.data.items
              : [];

    let persistedOrderItems: Array<Record<string, any>> = [];
    if (existingOrder?.id) {
      const { data: existingItems } = await supabase
        .from("order_items")
        .select("product_id, quantity, unit_price, subtotal")
        .eq("order_id", existingOrder.id);
      persistedOrderItems = Array.isArray(existingItems) ? existingItems : [];
    }

    const processingItems = rawOrderItems.length > 0 ? rawOrderItems : persistedOrderItems;

    if (existingOrder && !isPaidOrder) {
      return new Response(JSON.stringify({ success: true, ignored: true, reason: "duplicate_reference_pending" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (existingOrder && isPaidOrder && String(existingOrder.status ?? "").toUpperCase() === "PAID") {
      return new Response(JSON.stringify({ success: true, ignored: true, reason: "duplicate_reference_paid" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (shouldIgnoreWebsiteOrderEvent(payload, existingOrder)) {
      return new Response(JSON.stringify({ success: true, ignored: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    const resolvedItems = await Promise.all(
      (processingItems ?? []).map(async (item: any) => {
        const matchedProduct = await resolveStalloProductForWebsiteItem(supabase, item);
        const preferredProductId = (() => {
          const candidateValues = [
            matchedProduct?.id,
            item?.product_id,
            item?.productId,
            item?.externalId,
            item?.tapkoboId,
            item?.dashPosId,
            item?.tapkobo_id,
            item?.id,
          ].filter((value): value is string => typeof value === "string" && value.trim().length > 0)
            .map((value) => value.trim())
            .filter((value) => !isWebsiteLocalProductIdentifier(value));

          return candidateValues[0] ?? null;
        })();

        return {
          ...item,
          product_id: preferredProductId,
          quantity: Number(item.quantity ?? 0),
          unit_price: Number(item.unit_price ?? item.price ?? 0),
          subtotal: Number(item.subtotal ?? (Number(item.unit_price ?? item.price ?? 0) * Number(item.quantity ?? 0))),
        };
      })
    );

    const validCustomerId = order.customer_id && isUuid(order.customer_id) ? order.customer_id : null;
    let persistedCustomerId = validCustomerId;

    if (order.customer && (!persistedCustomerId || !isUuid(persistedCustomerId))) {
      const { data: customerRow, error: customerError } = await supabase.from("customers").insert({
        id: crypto.randomUUID(),
        organization_id: integration.organization_id,
        name: order.customer.name ?? "Website Customer",
        email: order.customer.email ?? null,
        phone: order.customer.phone ?? null,
      }).select("id").single();

      if (!customerError && customerRow) {
        persistedCustomerId = customerRow.id;
      }
    } else if (order.customer && persistedCustomerId) {
      await supabase.from("customers").upsert(
        {
          id: persistedCustomerId,
          organization_id: integration.organization_id,
          name: order.customer.name ?? "Website Customer",
          email: order.customer.email ?? null,
          phone: order.customer.phone ?? null,
        },
        { onConflict: "id" }
      );
    }

    const { data: branchRows } = await supabase
      .from("branches")
      .select("name")
      .eq("organization_id", integration.organization_id)
      .eq("is_active", true)
      .order("name");

    const realBranchNames = Array.from(new Set(
      (branchRows ?? [])
        .map((row: any) => String(row?.name ?? "").trim())
        .filter(isRealInventoryBranch)
    ));
    const deduction = resolveDeductionBranches(integration.inventory_deduction_branches, realBranchNames);
    const orderBranchName = deduction.branches[0] ?? realBranchNames[0] ?? "Main";

    const resolvedOrderStatus = isPaidOrder ? "PAID" : "PENDING";
    const orderInsert = {
      id: existingOrder?.id ?? crypto.randomUUID(),
      customer_id: persistedCustomerId,
      organization_id: integration.organization_id,
      branch_name: orderBranchName,
      subtotal: Number(order.subtotal ?? 0),
      tax: Number(order.tax ?? 0),
      discount: Number(order.discount ?? 0),
      total_amount: Number(order.total ?? order.total_amount ?? 0),
      payment_method: order.payment_method ?? "CARD",
      status: resolvedOrderStatus,
      reference_id: orderReferenceId || String(crypto.randomUUID()),
      created_at: order.created_at ?? new Date().toISOString(),
      sales_channel: "ONLINE",
    };

    let createdOrder: { id: string } | null = existingOrder ? { id: existingOrder.id } : null;
    if (!createdOrder) {
      const { data: insertedOrder, error: orderError } = await supabase
        .from("orders")
        .insert(orderInsert)
        .select("id")
        .single();

      if (orderError) throw orderError;
      createdOrder = insertedOrder;
    } else {
      const { error: orderUpdateError } = await supabase
        .from("orders")
        .update({
          customer_id: persistedCustomerId,
          organization_id: integration.organization_id,
          branch_name: orderBranchName,
          subtotal: Number(order.subtotal ?? 0),
          tax: Number(order.tax ?? 0),
          discount: Number(order.discount ?? 0),
          total_amount: Number(order.total ?? order.total_amount ?? 0),
          payment_method: order.payment_method ?? "CARD",
          status: resolvedOrderStatus,
          sales_channel: "ONLINE",
        })
        .eq("id", existingOrder.id);

      if (orderUpdateError) throw orderUpdateError;
    }

    if (!createdOrder?.id) {
      throw new Error("Order was not created or resolved for website sync");
    }

    const items = resolvedItems
      .filter((item: any) => Boolean(item.product_id) && isUuid(String(item.product_id)))
      .map((item: any) => ({
        order_id: createdOrder.id,
        product_id: item.product_id,
        quantity: Number(item.quantity ?? 0),
        unit_price: Number(item.unit_price ?? 0),
        subtotal: Number(item.subtotal ?? 0),
        organization_id: integration.organization_id,
      }));

    if (!existingOrder && items.length > 0) {
      const { error: itemsError } = await supabase
        .from("order_items")
        .insert(items);

      if (itemsError) throw itemsError;
    }

    if (!isPaidOrder) {
      await supabase
        .from("orders")
        .update({ status: "PENDING" })
        .eq("id", createdOrder.id);

      await supabase
        .from("website_integrations")
        .update({ last_sync: new Date().toISOString() })
        .eq("id", integration.id);

      return new Response(
        JSON.stringify({ success: true, order_id: createdOrder.id, deduction_skipped: true, status: "PENDING" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    for (const item of resolvedItems) {
      const resolvedProductId = (() => {
        const candidateValues = [
          item?.product_id,
          item?.productId,
          item?.externalId,
          item?.tapkoboId,
          item?.dashPosId,
          item?.tapkobo_id,
          item?.id,
        ].filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          .map((value) => value.trim())
          .filter((value) => !isWebsiteLocalProductIdentifier(value));

        return candidateValues[0] ?? null;
      })();

      if (!resolvedProductId || !isUuid(String(resolvedProductId))) continue;

      const quantityToRemove = Number(item.quantity ?? 0);
      if (quantityToRemove <= 0) continue;

      const { data: inventoryRows } = await supabase
        .from("inventory")
        .select("id, branch_name, current_stock")
        .eq("product_id", resolvedProductId);

      const realRows = (inventoryRows ?? []).filter((row: any) => isRealInventoryBranch(row?.branch_name));
      const targetBranchNames = deduction.mode === "specific" ? deduction.branches : deduction.branches;
      const reduction = calculateInventoryReductionByBranch(realRows, targetBranchNames, quantityToRemove);

      for (const deductionEntry of reduction.deductions) {
        const branchName = deductionEntry.branch_name;
        const row = realRows.find((candidate: any) => matchesSelectedBranch(candidate?.branch_name, [branchName]));
        if (!row?.id) continue;

        const nextStock = Math.max(0, Number(row.current_stock ?? 0) - Number(deductionEntry.deducted ?? 0));
        const { error: inventoryUpdateError } = await supabase
          .from("inventory")
          .update({ current_stock: nextStock, updated_at: new Date().toISOString() })
          .eq("id", row.id);

        if (inventoryUpdateError) throw inventoryUpdateError;

        const { error: movementError } = await supabase.from("stock_movements").insert({
          product_id: resolvedProductId,
          type: "OUT",
          quantity: deductionEntry.deducted,
          reason: "Website order",
          reference_id: createdOrder.id,
          branch_name: branchName,
          organization_id: integration.organization_id,
        });

        if (movementError) throw movementError;
      }

      const { data: refreshedInventory } = await supabase
        .from("inventory")
        .select("branch_name, current_stock")
        .eq("product_id", resolvedProductId);

      const websiteStock = stockFromInventoryRows(refreshedInventory, deduction);
      const specificRows = deduction.mode === "specific"
        ? (refreshedInventory ?? []).filter((row: any) => matchesSelectedBranch(row?.branch_name, deduction.branches) && isRealInventoryBranch(row?.branch_name))
        : [];

      try {
        await buildSignedProductRequest(
          integration.api_base_url,
          integration.api_key,
          {
            id: resolvedProductId,
            tapkoboId: resolvedProductId,
            stock: websiteStock,
            quantity: websiteStock,
            current_stock: websiteStock,
            branch_name: specificRows[0]?.branch_name ?? deduction.branches[0] ?? null,
            inventory: specificRows.map((row: any) => ({
              branch_name: row.branch_name,
              current_stock: Number(row.current_stock ?? 0),
            })),
          },
          resolvedProductId,
          "PATCH"
        );
      } catch (stockPushError) {
        console.error("Failed to push website stock after inbound order:", stockPushError);
      }
    }

    await supabase
      .from("orders")
      .update({ status: String(order.status ?? "PAID").toUpperCase() })
      .eq("id", createdOrder.id);

    // Update integration last sync time
    await supabase
      .from("website_integrations")
      .update({ last_sync: new Date().toISOString() })
      .eq("id", integration.id);

    return new Response(
      JSON.stringify({ success: true, order_id: createdOrder.id }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Order sync error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

async function handleOrderDeleteSync(supabase: any, webhookData: any, integration: WebsiteIntegration) {
  try {
    const orderId = webhookData?.order?.id ?? webhookData?.id ?? webhookData?.order_id;
    if (!orderId) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    const referenceId = String(orderId);
    const { data: existingOrder, error: matchError } = await supabase.from("orders").select("id").eq("reference_id", referenceId).maybeSingle();
    if (matchError) throw matchError;

    if (!existingOrder?.id) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    const { error: itemError } = await supabase.from("order_items").delete().eq("order_id", existingOrder.id);
    if (itemError) throw itemError;

    const { error } = await supabase.from("orders").delete().eq("id", existingOrder.id);
    if (error) throw error;

    await supabase.from("website_integrations").update({ last_sync: new Date().toISOString() }).eq("id", integration.id);

    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  } catch (error) {
    console.error("Order delete sync error:", error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

function shouldIgnoreWebsiteOrderEvent(
  payload: {
    source?: string;
    order?: { source?: string; id?: string; updated_at?: string; created_at?: string };
    id?: string;
    timestamp?: string;
  } | null | undefined,
  existingOrder?: { updated_at?: string | null }
) {
  if (!payload) return true;

  const source = payload.source ?? payload.order?.source ?? "";
  const id = payload.id ?? payload.order?.id ?? "";
  if (source === "tapkobo" || id.startsWith("web_") || id.startsWith("tapkobo_")) {
    return true;
  }

  const eventTimestamp = new Date(
    payload.timestamp ?? payload.order?.updated_at ?? payload.order?.created_at ?? ""
  ).getTime();
  const existingTimestamp = existingOrder?.updated_at ? new Date(existingOrder.updated_at).getTime() : Number.NaN;

  if (!Number.isNaN(eventTimestamp) && !Number.isNaN(existingTimestamp) && eventTimestamp <= existingTimestamp) {
    return true;
  }

  return false;
}

function normalizeWebsiteProduct(product: any) {
  const source = product && typeof product === "object" ? product : {};
  const nested = source.product ?? source.data ?? source.responseObject ?? source.result ?? {};
  const record = nested && typeof nested === "object" ? nested : source;

  const id = extractWebsiteProductId(record) ?? source.id ?? record.id ?? null;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const sku = typeof record.sku === "string" ? record.sku.trim() : (typeof source.sku === "string" ? source.sku.trim() : "");
  const category = typeof record.category === "string" ? record.category.trim().toUpperCase() :
    (typeof source.category === "string" ? source.category.trim().toUpperCase() : null);
  const variation = typeof record.variation === "string" ? record.variation.trim() :
    (typeof source.variation === "string" ? source.variation.trim() : null);
  const price = Number(record.price ?? source.price ?? record.base_price ?? source.base_price ?? 0);
  const cost = Number(record.cost ?? source.cost ?? record.cost_price ?? source.cost_price ?? 0);
  const image = record.image ?? source.image ?? record.image_url ?? source.image_url ?? null;
  const stock = Number(record.stock ?? source.stock ?? record.quantity ?? source.quantity ?? 0);

  return {
    id,
    name,
    sku,
    category,
    variation,
    price,
    cost,
    image,
    stock,
  };
}

async function handleProductSync(supabase: any, webhookData: any, integration: WebsiteIntegration) {
  try {
    const product = webhookData?.product || webhookData?.data || webhookData;

    if (!integration.sync_products) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    const normalizedProduct = normalizeWebsiteProduct(product);

    // Sync product to Stallo
    const tapkoboProduct = {
      id: normalizedProduct.id,
      organization_id: integration.organization_id,
      name: normalizedProduct.name,
      sku: normalizedProduct.sku,
      barcode: product?.barcode,
      category: normalizedProduct.category,
      variation: normalizedProduct.variation,
      base_price: normalizedProduct.price,
      cost_price: normalizedProduct.cost,
      image_url: normalizedProduct.image,
    };

    const { error } = await supabase
      .from("products")
      .upsert(tapkoboProduct, { onConflict: "id" });

    if (error) throw error;

    // Sync inventory
    if (normalizedProduct.stock !== undefined) {
      const { data: inventory } = await supabase
        .from("inventory")
        .select("id")
        .eq("product_id", normalizedProduct.id)
        .eq("branch_name", integration.website_name)
        .single();

      if (inventory) {
        await supabase
          .from("inventory")
          .update({ current_stock: normalizedProduct.stock })
          .eq("id", inventory.id);
      } else {
        await supabase.from("inventory").insert({
          product_id: normalizedProduct.id,
          branch_name: integration.website_name,
          current_stock: normalizedProduct.stock,
          organization_id: integration.organization_id,
        });
      }
    }

    await supabase
      .from("website_integrations")
      .update({ last_sync: new Date().toISOString() })
      .eq("id", integration.id);

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Product sync error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

async function handleStockSync(supabase: any, webhookData: any, integration: WebsiteIntegration) {
  try {
    const { product_id, quantity } = webhookData;

    await supabase
      .from("inventory")
      .update({ current_stock: quantity })
      .eq("product_id", product_id)
      .eq("branch_name", integration.website_name);

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Stock sync error:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

async function handleDashPosPush(req: Request, supabase: any, body: any): Promise<Response> {
  const organizationId = String(body?.organizationId ?? "");
  const resource = body?.resource;
  const mode = body?.mode;
  const resourceId = String(body?.resourceId ?? "");
  if (!organizationId || !resourceId || !["product", "order"].includes(resource) ||
    !["create", "update", "delete"].includes(mode)) {
    return new Response(JSON.stringify({ error: "Invalid sync request" }), { status: 400, headers: corsHeaders });
  }

  const authorization = await authorizeOrganizationMember(req, organizationId);
  if (!authorization.ok) {
    return new Response(JSON.stringify({ error: authorization.error }), {
      status: authorization.status,
      headers: corsHeaders,
    });
  }

  const { data: integrations, error: integrationsError } = await supabase
    .from("website_integrations")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("status", "active");
  if (integrationsError) throw integrationsError;

  const results: Array<{ integrationId: string; success: boolean }> = [];
  for (const integration of integrations ?? []) {
    if (resource === "product" && !integration.sync_products) continue;
    if (resource === "order" && !integration.sync_orders && mode !== "create") continue;

    try {
      if (resource === "product") {
        await pushProductForIntegration(supabase, integration, organizationId, resourceId, mode);
      } else {
        if (integration.sync_orders) {
          await pushOrderForIntegration(supabase, integration, organizationId, resourceId, mode);
        }
        if (mode === "create" && (integration.sync_products || integration.sync_orders)) {
          const { data: items, error: itemsError } = await supabase
            .from("order_items")
            .select("product_id")
            .eq("order_id", resourceId)
            .eq("organization_id", organizationId);
          if (itemsError) throw itemsError;
          const productIds = Array.from(new Set((items ?? []).map((item: any) => item.product_id).filter(Boolean)));
          for (const productId of productIds) {
            await pushProductForIntegration(supabase, integration, organizationId, productId, "update");
          }
        }
      }
      results.push({ integrationId: integration.id, success: true });
    } catch (error) {
      console.error(`Website ${resource} ${mode} sync failed for integration ${integration.id}:`, error);
      results.push({ integrationId: integration.id, success: false });
      await supabase.from("sync_logs").insert({
        integration_id: integration.id,
        event_type: `${resource}_${mode}`,
        source: "tapkobo",
        status: "failed",
        error_message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const failures = results.filter((result) => !result.success).length;
  return new Response(JSON.stringify({
    success: failures === 0,
    results,
  }), {
    status: failures > 0 && failures === results.length ? 502 : 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function pushProductForIntegration(
  supabase: any,
  integration: WebsiteIntegration,
  organizationId: string,
  productId: string,
  mode: "create" | "update" | "delete",
) {
  if (integration.product_sync_direction !== "tapkobo_to_website") return;

  let product: any = null;
  if (mode !== "delete") {
    const { data, error } = await supabase
      .from("products")
      .select("id,name,sku,category,variation,base_price,cost_price,image_url")
      .eq("id", productId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Product not found");
    product = data;
  }

  const { data: inventory, error: inventoryError } = await supabase
    .from("inventory")
    .select("branch_name,current_stock")
    .eq("product_id", productId)
    .eq("organization_id", organizationId);
  if (inventoryError) throw inventoryError;

  const configuredBranches = integration.inventory_deduction_branches ?? [];
  const allBranches = configuredBranches.length === 0 || configuredBranches.includes("__ALL__");
  const selectedInventory = allBranches
    ? inventory ?? []
    : (inventory ?? []).filter((row: any) => configuredBranches.includes(row.branch_name));
  const stock = selectedInventory.reduce((sum: number, row: any) => sum + Number(row.current_stock ?? 0), 0);
  const payload: Record<string, any> = mode === "delete"
    ? { id: productId, product_id: productId, productId, externalId: productId }
    : {
        id: product.id,
        name: product.name,
        sku: product.sku,
        category: product.category,
        variation: product.variation,
        price: Number(product.base_price),
        base_price: Number(product.base_price),
        cost: Number(product.cost_price),
        cost_price: Number(product.cost_price),
        image: product.image_url,
        image_url: product.image_url,
        stock,
        current_stock: stock,
        quantity: stock,
        product_id: product.id,
        productId: product.id,
        externalId: product.id,
        source: "tapkobo",
        synced_at: new Date().toISOString(),
        inventory: selectedInventory.map((row: any) => ({
          branch_name: row.branch_name,
          current_stock: Number(row.current_stock ?? 0),
        })),
      };
  const method = mode === "create" ? "POST" : mode === "delete" ? "DELETE" : "PATCH";
  let response: Response | null = null;
  if (mode === "create") {
    for (const path of ["/api/integrations/tapkobo/products", "/api/products"]) {
      response = await buildSignedDashPosRequest(integration.api_base_url, path, integration.api_key, payload, "POST");
      if (response.status !== 404) break;
    }
  } else {
    response = await buildSignedProductRequest(
      integration.api_base_url,
      integration.api_key,
      payload,
      productId,
      method,
    );
  }
  if (!response?.ok) throw new Error(`Website rejected product sync: ${response?.status ?? "unknown"}`);

  await supabase.from("sync_logs").insert({
    integration_id: integration.id,
    event_type: `product_${mode}`,
    source: "tapkobo",
    data: { product_id: productId },
    status: "success",
  });
}

async function pushOrderForIntegration(
  supabase: any,
  integration: WebsiteIntegration,
  organizationId: string,
  orderId: string,
  mode: "create" | "update" | "delete",
) {
  if (mode === "delete") {
    let lastStatus = 404;
    for (const path of [`/api/orders/${orderId}`, `/api/integrations/tapkobo/orders/${orderId}`]) {
      const response = await buildSignedDashPosRequest(integration.api_base_url, path, integration.api_key, undefined, "DELETE");
      lastStatus = response.status;
      if (response.status === 404) continue;
      if (!response.ok) throw new Error(`Website rejected order deletion: ${response.status}`);
      await supabase.from("sync_logs").insert({
        integration_id: integration.id,
        event_type: "order_deleted",
        source: "tapkobo",
        data: { order_id: orderId },
        status: "success",
      });
      return;
    }
    throw new Error(`No compatible website order delete endpoint was available (${lastStatus})`);
  }

  const { data: order, error } = await supabase
    .from("orders")
    .select("id,customer_id,total_amount,status,created_at,customer:customers(name),items:order_items(product_id,quantity,unit_price,subtotal)")
    .eq("id", orderId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!order) throw new Error("Order not found");
  const customer = Array.isArray(order.customer) ? order.customer[0] : order.customer;
  const payload = {
    id: order.id,
    order_id: order.id,
    customer_id: order.customer_id,
    customerId: order.customer_id,
    customer: {
      id: order.customer_id,
      name: customer?.name ?? order.customer_id,
    },
    items: (order.items ?? []).map((item: any) => ({
      product_id: item.product_id,
      productId: item.product_id,
      externalId: item.product_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      subtotal: Number(item.unit_price) * Number(item.quantity),
    })),
    subtotal: order.total_amount,
    total: order.total_amount,
    total_amount: order.total_amount,
    amount: order.total_amount,
    payment_method: "CASH",
    status: String(order.status ?? "PENDING").toUpperCase() === "PAID" ? "PAID" : "PENDING",
    source: "tapkobo",
    created_at: order.created_at,
  };
  const paths = mode === "create"
    ? ["/api/orders", "/api/integrations/tapkobo/orders"]
    : [`/api/orders/${orderId}`, `/api/integrations/tapkobo/orders/${orderId}`];

  let lastStatus = 404;
  for (const path of paths) {
    const response = await buildSignedDashPosRequest(
      integration.api_base_url,
      path,
      integration.api_key,
      payload,
      mode === "create" ? "POST" : "PATCH",
    );
    lastStatus = response.status;
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Website rejected order sync: ${response.status}`);
    await supabase.from("sync_logs").insert({
      integration_id: integration.id,
      event_type: mode === "create" ? "order_created" : "order_updated",
      source: "tapkobo",
      data: { order_id: orderId },
      status: "success",
    });
    return;
  }
  throw new Error(`No compatible website order endpoint was available (${lastStatus})`);
}

function normalizeWebsiteCollectionResponse<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }

  if (!payload || typeof payload !== "object") {
    return [];
  }

  const record = payload as Record<string, unknown>;

  if (Array.isArray(record[key])) {
    return record[key] as T[];
  }

  const nested = record.responseObject;
  if (nested && typeof nested === "object" && Array.isArray((nested as Record<string, unknown>)[key])) {
    return ((nested as Record<string, unknown>)[key] ?? []) as T[];
  }

  return [];
}

async function buildSignedDashPosRequest(baseUrl: string, path: string, apiKey: string, payload: Record<string, any> | undefined, method: "GET" | "POST" | "PATCH" | "DELETE" = "POST") {
  const rawBody = payload ? JSON.stringify(payload) : undefined;
  const hex = rawBody ? await signHmacHex(apiKey, rawBody) : "";
  const controller = new AbortController();
  const REQUEST_TIMEOUT_MS = 60_000;
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    return await fetch(`${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
        ...(rawBody ? { "X-Stallo-Signature": hex, "X-TapKobo-Signature": hex } : {}),
      },
      ...(rawBody ? { body: rawBody } : {}),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function extractWebsiteProductId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;

  const record = payload as Record<string, any>;

  const directIdFields = [record.id, record.tapkoboId, record.dashPosId, record.productId, record.externalId];
  for (const value of directIdFields) {
    if (typeof value === "string" && value.trim()) return value;
  }

  if (typeof record._id === "string" && record._id.trim()) return record._id;

  const nestedProduct = record.product ?? record.data ?? record.responseObject ?? record.result;
  if (nestedProduct && typeof nestedProduct === "object") {
    const nestedId = extractWebsiteProductId(nestedProduct);
    if (nestedId) return nestedId;
  }

  if (Array.isArray(record.products)) {
    for (const entry of record.products) {
      const found = extractWebsiteProductId(entry);
      if (found) return found;
    }
  }

  const images = Array.isArray(record.images) ? record.images : (Array.isArray(record.data?.images) ? record.data.images : []);
  for (const img of images) {
    const pub = img?.public_id || img?.publicId || img?.public;
    if (typeof pub === "string") {
      const m = pub.match(/tapkobo_([0-9a-fA-F-]{8,})/);
      if (m && m[1]) return m[1];
    }
  }

  return null;
}

function productMatchesDashPosId(record: any, productId: string): boolean {
  if (!record || typeof record !== "object") return false;

  const values = [
    record.id,
    record.tapkoboId,
    record.dashPosId,
    record.productId,
    record.externalId,
    record._id,
  ];

  if (values.some((value) => value === productId)) return true;

  const images = Array.isArray(record.images) ? record.images : [];
  for (const img of images) {
    const pub = img?.public_id || img?.publicId || img?.public;
    if (typeof pub === "string" && (pub === `tapkobo_${productId}` || pub.includes(`tapkobo_${productId}`))) return true;
  }

  const nested = record.product ?? record.data ?? record.responseObject ?? record.result;
  if (nested && typeof nested === "object" && productMatchesDashPosId(nested, productId)) return true;

  if (Array.isArray(record.products)) {
    return record.products.some((item: any) => productMatchesDashPosId(item, productId));
  }

  return false;
}

async function verifyProductWasPersisted(baseUrl: string, apiKey: string, productId: string): Promise<boolean> {
  const candidatePaths = [
    `/api/products/${productId}`,
    `/api/integrations/tapkobo/products/${productId}`,
  ];

  for (const candidatePath of candidatePaths) {
    try {
      const response = await buildSignedDashPosRequest(baseUrl, candidatePath, apiKey, undefined, "GET");
      if (!response.ok) {
        if (response.status === 404 || response.status === 400) continue;
      }

      const text = await response.text();
      if (!text) continue;

      if (text.includes(productId) || text.includes(`tapkobo_${productId}`)) return true;

      try {
        const payload = JSON.parse(text);
        const data = payload?.data ?? payload;
        if (productMatchesDashPosId(data, productId)) return true;

        const remoteId = extractWebsiteProductId(payload);
        if (remoteId === productId) return true;
        if (remoteId && remoteId.includes(productId)) return true;
      } catch {
        // ignore JSON parse errors and continue
      }
    } catch {
      // Continue to other candidate routes; do not trust a false success.
    }
  }

  try {
    const collectionUrl = `${baseUrl.replace(/\/$/, "")}/api/products`;
    const resp = await fetch(collectionUrl, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
    });

    if (resp.ok) {
      const txt = await resp.text();
      if (!txt) return false;

      if (txt.includes(productId) || txt.includes(`tapkobo_${productId}`)) return true;

      try {
        const json = JSON.parse(txt);
        const items = normalizeWebsiteCollectionResponse<any>(json, "products");
        for (const it of items) {
          if (productMatchesDashPosId(it, productId)) return true;
          if (extractWebsiteProductId(it) === productId) return true;
        }
      } catch {
        // ignore parse errors
      }
    }
  } catch {
    // ignore fallback errors
  }

  return false;
}

async function buildSignedProductRequest(baseUrl: string, apiKey: string, payload: Record<string, any>, productId?: string, method: "POST" | "PATCH" | "DELETE" = "POST") {
  const candidatePaths = [] as string[];

  if (productId) {
    candidatePaths.push(`/api/integrations/tapkobo/products/${productId}`, `/api/products/${productId}`);
  } else {
    candidatePaths.push("/api/integrations/tapkobo/products", "/api/products");
  }

  let lastError: any = null;

  for (const candidatePath of candidatePaths) {
    try {
      const response = await buildSignedDashPosRequest(baseUrl, candidatePath, apiKey, payload, method);
      if (response.status !== 404) {
        return response;
      }
      lastError = new Error(`Route not found: ${candidatePath}`);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) throw lastError;
  throw new Error("No compatible website product route was available");
}

async function pushDashPosProductsToWebsite(supabase: any, integration: WebsiteIntegration) {
  // Use server-side pagination to support arbitrarily large catalogs.
  const FETCH_BATCH_SIZE = 1000; // number of products to fetch per request
  const PROCESS_BATCH_SIZE = 200; // number of items to process concurrently per batch
  const concurrency = Math.min(8, Math.max(1, Math.floor(PROCESS_BATCH_SIZE / 25)));

  // Simple concurrency-limited mapper with single retry on transient failures.
  async function asyncPool<T, R>(poolLimit: number, array: T[], iteratorFn: (item: T) => Promise<R>) {
    const ret: PromiseSettledResult<R>[] = [] as any;
    const executing: Promise<void>[] = [];

    for (const item of array) {
      const p = (async () => iteratorFn(item))()
        .then((v) => ({ status: "fulfilled", value: v } as PromiseFulfilledResult<R>))
        .catch((err) => ({ status: "rejected", reason: err } as PromiseRejectedResult));

      ret.push(p as unknown as PromiseSettledResult<R>);

      const e = p.then(() => undefined).catch(() => undefined);
      executing.push(e);

      if (executing.length >= poolLimit) {
        await Promise.race(executing);
        // remove settled promises from executing
        for (let i = executing.length - 1; i >= 0; i--) {
          if (i > poolLimit * 2) executing.splice(i, 1);
        }
      }
    }

    return Promise.all(ret as any) as Promise<PromiseSettledResult<R>[]>;
  }

  let acceptedCount = 0;

  // Paginated fetch loop: fetch FETCH_BATCH_SIZE rows at a time and process them in smaller processing batches.
  let fetchOffset = 0;
  while (true) {
    const start = fetchOffset;
    const end = fetchOffset + FETCH_BATCH_SIZE - 1;
    const { data: fetched, error: fetchError } = await supabase
      .from("products")
      .select("id, sku, name, category, base_price, cost_price, image_url, inventory(current_stock, branch_name)")
      .eq("organization_id", integration.organization_id)
      .order("id", { ascending: true })
      .range(start, end);

    if (fetchError) throw fetchError;
    const batch = fetched || [];
    if (!batch || batch.length === 0) break;

    // Process this fetched batch in smaller chunks to limit concurrent work
    for (let i = 0; i < batch.length; i += PROCESS_BATCH_SIZE) {
      const processingSlice = batch.slice(i, i + PROCESS_BATCH_SIZE);

      const results = await asyncPool(
        concurrency,
        processingSlice,
        async (product: any) => {
      const inventory = Array.isArray(product.inventory) ? product.inventory : [];
      const deduction = resolveDeductionBranches(integration.inventory_deduction_branches, []);
      const selectedInventory = deduction.mode === "specific"
        ? inventory.filter((row: any) => isRealInventoryBranch(row?.branch_name) && matchesSelectedBranch(row?.branch_name, deduction.branches))
        : inventory.filter((row: any) => isRealInventoryBranch(row?.branch_name));
      const stock = selectedInventory.reduce((sum: number, row: any) => sum + Number(row?.current_stock ?? 0), 0);

      const payload = {
        id: product.id,
        tapkoboId: product.id,
        name: product.name,
        sku: product.sku,
        category: product.category,
        price: Number(product.base_price ?? 0),
        cost: Number(product.cost_price ?? 0),
        image: product.image_url,
        stock,
        ...(deduction.mode === "specific" && selectedInventory.length > 0
          ? {
              branch_name: selectedInventory[0]?.branch_name,
              inventory: selectedInventory.map((row: any) => ({
                branch_name: row.branch_name,
                current_stock: Number(row?.current_stock ?? 0),
              })),
              stock_by_branch: Object.fromEntries(
                selectedInventory.map((row: any) => [String(row?.branch_name ?? ""), Number(row?.current_stock ?? 0)])
              ),
            }
          : {}),
      };

      // Try update, if transient failure or abort occurs, retry once.
      let attempt = 0;
      const maxAttempts = 2;
      while (attempt < maxAttempts) {
        attempt++;
        console.log(`Sync attempt ${attempt} for product ${product.id}`);
        try {
          const updateResponse = await buildSignedProductRequest(
            integration.api_base_url,
            integration.api_key,
            payload,
            product.id,
            "PATCH"
          );

          if (updateResponse.ok) {
            const updateText = await updateResponse.text();

            // First try to treat the response body as evidence of persistence.
            try {
              const payload = JSON.parse(updateText);
              const data = payload?.data ?? payload;
              if (productMatchesDashPosId(data, product.id) || extractWebsiteProductId(payload) === product.id || (typeof updateText === "string" && updateText.includes(`tapkobo_${product.id}`))) {
                acceptedCount += 1;
                console.log(`Updated product ${product.id} successfully (response body verified)`);
                return product.id;
              }
            } catch {
              // ignore parse errors and fall through to external verification
            }

            const verified = await verifyProductWasPersisted(integration.api_base_url, integration.api_key, product.id);
            if (!verified) {
              throw new Error(`Website accepted write for ${product.id} but did not persist it. Response: ${updateText || "empty body"}`);
            }

            acceptedCount += 1;
            console.log(`Updated product ${product.id} successfully`);
            return product.id;
          }

          const updateBody = await updateResponse.text();
          const status = updateResponse.status;

          if (status === 404 || status === 400 || status === 409) {
            const createResponse = await buildSignedProductRequest(
              integration.api_base_url,
              integration.api_key,
              payload,
              undefined,
              "POST"
            );

            if (createResponse.ok) {
              const createText = await createResponse.text();

              // Accept create response body as persistence evidence if it contains the id or tapkobo_<id>
              try {
                const payload = JSON.parse(createText);
                const data = payload?.data ?? payload;
                if (productMatchesDashPosId(data, product.id) || extractWebsiteProductId(payload) === product.id || (typeof createText === "string" && createText.includes(`tapkobo_${product.id}`))) {
                  acceptedCount += 1;
                  console.log(`Created product ${product.id} successfully (response body verified)`);
                  return product.id;
                }
              } catch {
                // ignore and fall back
              }

              const verified = await verifyProductWasPersisted(integration.api_base_url, integration.api_key, product.id);
              if (!verified) {
                throw new Error(`Website accepted create for ${product.id} but did not persist it. Response: ${createText || "empty body"}`);
              }

              acceptedCount += 1;
              console.log(`Created product ${product.id} successfully`);
              return product.id;
            }
            const createBody = await createResponse.text();
            console.error(`Create failed for product ${product.id}: ${createResponse.status} ${createBody}`);
            throw new Error(`Website rejected product ${product.id}: ${createResponse.status} ${createBody}`);
          }

          // For other status codes, throw to trigger retry logic for transient errors
          console.error(`Update failed for product ${product.id}: ${status} ${updateBody}`);
          throw new Error(`Website rejected product ${product.id}: ${status} ${updateBody}`);
        } catch (err: any) {
          console.error(`Sync error for product ${product.id} on attempt ${attempt}: ${err?.message || err}`);
          // If it's the last attempt, rethrow
          if (attempt >= maxAttempts) throw err;
          // otherwise, wait a short backoff then retry
          await new Promise((res) => setTimeout(res, 500 * attempt));
        }
      }
      return product.id;
    }
  );

    // loop continues to next processing slice or fetch page
    }

    // pause between fetch pages to avoid overwhelming the remote website
    fetchOffset += batch.length;
    if (batch.length === FETCH_BATCH_SIZE) {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    break;
  }

  return acceptedCount;
}

async function performFullSync(supabase: any, integration: WebsiteIntegration) {
  try {
    const syncLog = {
      started_at: new Date().toISOString(),
      products_synced: 0,
      orders_synced: 0,
      errors: [] as string[],
    };

    if (integration.sync_products) {
      try {
        syncLog.products_synced = await pushDashPosProductsToWebsite(supabase, integration);
      } catch (error) {
        syncLog.errors.push(`Product sync failed: ${error.message}`);
      }
    }

    if (integration.sync_orders) {
      try {
        const response = await fetch(`${integration.api_base_url}/api/orders`, {
          headers: {
            Authorization: `Bearer ${integration.api_key}`,
          },
        });

        if (response.ok) {
          const payload = await response.json();
          const orders = normalizeWebsiteCollectionResponse(payload, "orders");
          for (const order of orders) {
            await handleOrderSync(supabase, { order }, integration);
          }
          syncLog.orders_synced = orders.length;
        }
      } catch (error) {
        syncLog.errors.push(`Order sync failed: ${error.message}`);
      }
    }

    syncLog.started_at = new Date().toISOString();

    await supabase
      .from("website_integrations")
      .update({
        last_sync: new Date().toISOString(),
        status: syncLog.errors.length > 0 ? "error" : "active",
        error_message: syncLog.errors.length > 0 ? syncLog.errors.join("; ") : null,
      })
      .eq("id", integration.id);

    return syncLog;
  } catch (error) {
    console.error("Full sync error:", error);
    throw error;
  }
}
