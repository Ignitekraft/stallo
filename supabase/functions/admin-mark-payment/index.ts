import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const body = await req.json();
    const { organization_id, email, amount } = body as { organization_id?: string; email?: string; amount?: number };
    if (!organization_id || !email || !amount) return new Response(JSON.stringify({ error: "missing parameters" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Verify caller is owner
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: mem } = await admin.from("organization_members").select("role,user_id").eq("organization_id", organization_id).eq("user_id", userRes.user.id).maybeSingle();
    if (!mem || mem.role !== "owner") return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Find customer by email
    const { data: customer } = await admin.from("customers").select("id,organization_id").eq("organization_id", organization_id).eq("email", email).maybeSingle();
    if (!customer) return new Response(JSON.stringify({ error: "customer not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Insert a manual payment (debt payment or direct payment record)
    const { data: payment, error: payErr } = await admin.from("debt_payments").insert({ organization_id, customer_id: customer.id, amount, notes: "Manual mark by admin" }).select().single();
    if (payErr) throw payErr;

    // Record admin action in audit log
    const { error: logErr } = await admin.from("admin_actions").insert({ organization_id, performed_by: userRes.user.id, action_type: "mark_payment", details: { customer_id: customer.id, amount } });
    if (logErr) console.error("Failed to record admin action:", logErr);

    // Optionally, mark related debts as paid via RPC (not implemented here)

    return new Response(JSON.stringify({ ok: true, payment }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
