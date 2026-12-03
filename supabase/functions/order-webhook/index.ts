// Public webhook receiver for incoming orders. Idempotent on reference_id.
// Authentication: requires `x-api-key: <key>` header that maps to an
// organization via the api_keys table. All inserts are scoped to that org.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-api-key",
};

interface IncomingItem {
  sku?: string;
  product_id?: string;
  quantity: number;
  unit_price?: number;
}
interface IncomingOrder {
  reference_id: string; // REQUIRED for idempotency
  customer?: { id?: string; name?: string; email?: string; phone?: string };
  items: IncomingItem[];
  tax?: number;
  discount?: number;
  payment_method?: string;
  branch_name?: string;
}

async function sha256Hex(text: string): Promise<string> {
  const enc = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // ---------- AUTH ----------
  const apiKey = req.headers.get("x-api-key") || "";
  if (!apiKey || apiKey.length < 16) {
    return json({ error: "missing or invalid x-api-key" }, 401);
  }
  const keyHash = await sha256Hex(apiKey);
  const { data: orgIdRow } = await supabase.rpc("resolve_org_by_api_key_hash", { _hash: keyHash });
  const orgId = (orgIdRow as unknown as string) || null;
  if (!orgId) return json({ error: "invalid api key" }, 403);

  // touch last_used_at (best effort)
  await supabase.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("key_hash", keyHash);

  try {
    const body = (await req.json()) as IncomingOrder;
    if (!body?.reference_id || !Array.isArray(body.items) || body.items.length === 0) {
      return json({ error: "reference_id and items[] are required" }, 400);
    }

    // ---------- IDEMPOTENCY (per org) ----------
    const { data: existing } = await supabase
      .from("orders")
      .select("id, status, reference_id")
      .eq("organization_id", orgId)
      .eq("reference_id", body.reference_id)
      .maybeSingle();

    if (existing) {
      await supabase.from("sync_logs").insert({
        source: "webhook",
        operation: "order.create",
        status: "SUCCESS",
        reference_id: body.reference_id,
        payload: body as unknown as Record<string, unknown>,
        error_message: "duplicate ignored",
        organization_id: orgId,
      });
      return json({ ok: true, duplicate: true, order_id: existing.id });
    }

    // ---------- RESOLVE PRODUCTS (within this org) ----------
    const skus = body.items.filter((i) => i.sku && !i.product_id).map((i) => i.sku!) as string[];
    const skuMap = new Map<string, { id: string; base_price: number }>();
    if (skus.length) {
      const { data: prods } = await supabase
        .from("products")
        .select("id, sku, base_price")
        .eq("organization_id", orgId)
        .in("sku", skus);
      (prods ?? []).forEach((p) => skuMap.set(p.sku, { id: p.id, base_price: Number(p.base_price) }));
    }

    const resolved = body.items.map((it) => {
      const matched = it.product_id ? null : (it.sku ? skuMap.get(it.sku) : null);
      const product_id = it.product_id ?? matched?.id;
      if (!product_id) throw new Error(`Unknown product for sku=${it.sku}`);
      const unit_price = it.unit_price ?? matched?.base_price ?? 0;
      return {
        product_id,
        quantity: it.quantity,
        unit_price,
        subtotal: unit_price * it.quantity,
      };
    });

    const subtotal = resolved.reduce((s, r) => s + r.subtotal, 0);
    const tax = body.tax ?? 0;
    const discount = body.discount ?? 0;
    const total = subtotal + tax - discount;

    // ---------- CUSTOMER (within this org) ----------
    let customer_id: string | null = body.customer?.id ?? null;
    if (!customer_id && body.customer?.name) {
      const { data: c } = await supabase
        .from("customers")
        .insert({
          name: body.customer.name,
          email: body.customer.email,
          phone: body.customer.phone,
          organization_id: orgId,
        })
        .select("id")
        .single();
      customer_id = c?.id ?? null;
    }

    // ---------- ORDER ----------
    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .insert({
        customer_id,
        subtotal,
        tax,
        discount,
        total_amount: total,
        status: "PENDING",
        payment_method: body.payment_method ?? "WEBHOOK",
        reference_id: body.reference_id,
        branch_name: body.branch_name ?? "Main",
        organization_id: orgId,
        sales_channel: "ONLINE",
      })
      .select()
      .single();
    if (orderErr) throw orderErr;

    const { error: itemsErr } = await supabase
      .from("order_items")
      .insert(resolved.map((r) => ({ ...r, order_id: order.id, organization_id: orgId })));
    if (itemsErr) {
      const { data: delData, error: delErr } = await supabase.from("orders").delete().eq("id", order.id).select("id");
      if (delErr) console.error("Failed to cleanup order after items error:", delErr);
      if (!delData || (Array.isArray(delData) && delData.length === 0)) console.warn("Cleanup delete did not remove order", order.id);
      throw itemsErr;
    }

    await supabase.from("sync_logs").insert({
      source: "webhook",
      operation: "order.create",
      status: "SUCCESS",
      reference_id: body.reference_id,
      payload: body as unknown as Record<string, unknown>,
      organization_id: orgId,
    });

    return json({ ok: true, order_id: order.id, total, status: "PENDING" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try {
      await supabase.from("sync_logs").insert({
        source: "webhook",
        operation: "order.create",
        status: "FAILED",
        error_message: msg,
        organization_id: orgId,
      });
    } catch (_) { /* ignore */ }
    return json({ error: msg }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
