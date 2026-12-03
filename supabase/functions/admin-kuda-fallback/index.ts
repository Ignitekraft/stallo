import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const body = await req.json();
    const { organization_id, amount, reference, email, phone } = body as { organization_id?: string; amount?: number; reference?: string; email?: string; phone?: string };
    if (!organization_id || !amount) return new Response(JSON.stringify({ error: "missing parameters" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Verify caller is owner
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: mem } = await admin.from("organization_members").select("role,user_id,organization_id").eq("organization_id", organization_id).eq("user_id", userRes.user.id).maybeSingle();
    if (!mem || mem.role !== "owner") return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Find customer by email or phone (prefer email)
    let customerId: string | null = null;
    if (email) {
      const { data: cust } = await admin.from("customers").select("id").eq("organization_id", organization_id).eq("email", email).maybeSingle();
      customerId = cust?.id ?? null;
    }
    if (!customerId && phone) {
      const { data: cust } = await admin.from("customers").select("id").eq("organization_id", organization_id).eq("phone_whatsapp", phone).maybeSingle();
      customerId = cust?.id ?? null;
    }

    // Insert a payment record (debt_payments table used for manual payments)
    const { data: payment, error: payErr } = await admin.from("debt_payments").insert({ organization_id, customer_id: customerId, amount, notes: reference ? `Kuda fallback: ${reference}` : "Kuda fallback" }).select().single();
    if (payErr) throw payErr;

    // Log admin action
    const { error: logErr } = await admin.from("admin_actions").insert({ organization_id, performed_by: userRes.user.id, action_type: "kuda_fallback", details: { reference, amount, customer_id: customerId, email, phone } });
    if (logErr) console.error("Failed to record kuda fallback action:", logErr);

    return new Response(JSON.stringify({ ok: true, payment }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
