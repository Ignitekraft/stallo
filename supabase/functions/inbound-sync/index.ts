// Public inbound sync endpoint for ecommerce sites (Shopify, WooCommerce,
// custom React/CMS storefronts). Accepts product upserts, inventory updates
// and order pushes, all authenticated via the workspace API key.
//
// Auth: header `x-api-key: <key>` — resolves to organization_id.
//
// POST body shapes:
//   { type: "product.upsert",  products: [{sku, name, base_price, ...}] }
//   { type: "inventory.set",   updates: [{sku, branch_name, current_stock}] }
//   { type: "order.create",    reference_id, items:[...], customer?, ... }
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-api-key",
};

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const apiKey = req.headers.get("x-api-key") || "";
  if (!apiKey || apiKey.length < 16) return json({ error: "missing or invalid x-api-key" }, 401);
  const keyHash = await sha256Hex(apiKey);
  const { data: orgIdRow } = await supabase.rpc("resolve_org_by_api_key_hash", { _hash: keyHash });
  const orgId = (orgIdRow as unknown as string) || null;
  if (!orgId) return json({ error: "invalid api key" }, 403);

  await supabase.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("key_hash", keyHash);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid json" }, 400); }

  const logSync = (status: "SUCCESS" | "FAILED", operation: string, error_message?: string) =>
    supabase.from("sync_logs").insert({
      source: "inbound-sync",
      operation,
      status,
      payload: body as Record<string, unknown>,
      error_message: error_message ?? null,
      organization_id: orgId,
    });

  try {
    const type = String(body?.type || "");

    // ---------- PRODUCT UPSERT ----------
    if (type === "product.upsert") {
      const products: any[] = Array.isArray(body.products) ? body.products : [];
      if (!products.length) return json({ error: "products[] required" }, 400);
      const rows = products
        .filter((p) => p?.sku && p?.name)
        .map((p) => ({
          organization_id: orgId,
          sku: String(p.sku),
          name: String(p.name),
          description: p.description ?? null,
          category: p.category ?? null,
          base_price: Number(p.base_price ?? p.price ?? 0),
          cost_price: p.cost_price != null ? Number(p.cost_price) : null,
          image_url: p.image_url ?? null,
          variation: p.variation ?? null,
          currency: p.currency ?? "NGN",
        }));
      if (!rows.length) return json({ error: "no valid products" }, 400);
      // Manual upsert per (org, sku) — no unique constraint guaranteed globally.
      const skus = rows.map((r) => r.sku);
      const { data: existing } = await supabase
        .from("products")
        .select("id, sku")
        .eq("organization_id", orgId)
        .in("sku", skus);
      const bySku = new Map((existing ?? []).map((e: any) => [e.sku, e.id]));
      const inserts: any[] = [];
      let updated = 0;
      for (const r of rows) {
        const id = bySku.get(r.sku);
        if (id) {
          const { error } = await supabase.from("products").update(r).eq("id", id);
          if (!error) updated++;
        } else {
          inserts.push(r);
        }
      }
      let inserted = 0;
      if (inserts.length) {
        const { data, error } = await supabase.from("products").insert(inserts).select("id");
        if (error) throw error;
        inserted = data?.length ?? 0;
      }
      await logSync("SUCCESS", "product.upsert");
      return json({ ok: true, inserted, updated });
    }

    // ---------- INVENTORY SET ----------
    if (type === "inventory.set") {
      const updates: any[] = Array.isArray(body.updates) ? body.updates : [];
      if (!updates.length) return json({ error: "updates[] required" }, 400);

      const skus = updates.map((u) => u.sku).filter(Boolean);
      const { data: prods } = await supabase
        .from("products").select("id, sku")
        .eq("organization_id", orgId).in("sku", skus);
      const idBySku = new Map((prods ?? []).map((p: any) => [p.sku, p.id]));

      let applied = 0;
      const skipped: string[] = [];
      for (const u of updates) {
        const pid = idBySku.get(u.sku);
        if (!pid) { skipped.push(u.sku); continue; }
        const branch = u.branch_name ?? "Main";
        const { data: inv } = await supabase.from("inventory")
          .select("id").eq("product_id", pid).eq("branch_name", branch).maybeSingle();
        if (inv?.id) {
          const { error } = await supabase.from("inventory")
            .update({ current_stock: Number(u.current_stock), reorder_point: u.reorder_point != null ? Number(u.reorder_point) : undefined })
            .eq("id", inv.id);
          if (!error) applied++;
        } else {
          const { error } = await supabase.from("inventory").insert({
            organization_id: orgId,
            product_id: pid,
            branch_name: branch,
            current_stock: Number(u.current_stock),
            reorder_point: u.reorder_point != null ? Number(u.reorder_point) : 0,
          });
          if (!error) applied++;
        }
      }
      await logSync("SUCCESS", "inventory.set");
      return json({ ok: true, applied, skipped });
    }

    // ---------- ORDER CREATE (mirrors order-webhook) ----------
    if (type === "order.create" || type === "order") {
      const ref = body.reference_id;
      const items = body.items;
      if (!ref || !Array.isArray(items) || items.length === 0)
        return json({ error: "reference_id and items[] are required" }, 400);

      const { data: existing } = await supabase.from("orders")
        .select("id").eq("organization_id", orgId).eq("reference_id", ref).maybeSingle();
      if (existing) {
        await logSync("SUCCESS", "order.create", "duplicate ignored");
        return json({ ok: true, duplicate: true, order_id: existing.id });
      }

      const skus = items.filter((i: any) => i.sku && !i.product_id).map((i: any) => i.sku);
      const skuMap = new Map<string, { id: string; base_price: number }>();
      if (skus.length) {
        const { data: prods } = await supabase.from("products")
          .select("id, sku, base_price").eq("organization_id", orgId).in("sku", skus);
        (prods ?? []).forEach((p: any) => skuMap.set(p.sku, { id: p.id, base_price: Number(p.base_price) }));
      }
      const resolved = items.map((it: any) => {
        const matched = it.product_id ? null : (it.sku ? skuMap.get(it.sku) : null);
        const product_id = it.product_id ?? matched?.id;
        if (!product_id) throw new Error(`Unknown product for sku=${it.sku}`);
        const unit_price = it.unit_price ?? matched?.base_price ?? 0;
        return { product_id, quantity: it.quantity, unit_price, subtotal: unit_price * it.quantity };
      });
      const subtotal = resolved.reduce((s, r) => s + r.subtotal, 0);
      const tax = body.tax ?? 0;
      const discount = body.discount ?? 0;
      const total = subtotal + tax - discount;

      let customer_id: string | null = body.customer?.id ?? null;
      if (!customer_id && body.customer?.name) {
        const { data: c } = await supabase.from("customers").insert({
          name: body.customer.name, email: body.customer.email,
          phone: body.customer.phone, organization_id: orgId,
        }).select("id").single();
        customer_id = c?.id ?? null;
      }

      const { data: order, error: orderErr } = await supabase.from("orders").insert({
        customer_id, subtotal, tax, discount, total_amount: total,
        status: "PENDING",
        payment_method: body.payment_method ?? "ECOMMERCE",
        reference_id: ref, branch_name: body.branch_name ?? "Main",
        organization_id: orgId,
        sales_channel: "ONLINE",
      }).select().single();
      if (orderErr) throw orderErr;

      const { error: itemsErr } = await supabase.from("order_items")
        .insert(resolved.map((r) => ({ ...r, order_id: order.id, organization_id: orgId })));
      if (itemsErr) {
        const { data: delData, error: delErr } = await supabase.from("orders").delete().eq("id", order.id).select("id");
        if (delErr) console.error("Failed to cleanup order after items error:", delErr);
        if (!delData || (Array.isArray(delData) && delData.length === 0)) console.warn("Cleanup delete did not remove order", order.id);
        throw itemsErr;
      }

      await logSync("SUCCESS", "order.create");
      return json({ ok: true, order_id: order.id, total, status: "PENDING" });
    }

    return json({ error: `unknown type: ${type}. Valid: product.upsert, inventory.set, order.create` }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await logSync("FAILED", body?.type ?? "unknown", msg);
    return json({ error: msg }, 500);
  }
});
