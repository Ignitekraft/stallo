import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "GET") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: isAdmin } = await admin.from("platform_admins").select("user_id").eq("user_id", userRes.user.id).maybeSingle();
    if (!isAdmin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data, error } = await admin
      .from("platform_subscription_requests")
      .select("id, organization_id, requested_plan, payer_name, payment_reference, amount, billing_period, duration_days, status, created_at, organizations(name)")
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error) throw error;

    const requests = (data ?? []).map((row: any) => ({
      id: row.id,
      organization_id: row.organization_id,
      requested_plan: row.requested_plan,
      payer_name: row.payer_name,
      payment_reference: row.payment_reference,
      amount: row.amount,
      billing_period: row.billing_period || "monthly",
      duration_days: Number(row.duration_days ?? (row.billing_period === "annual" ? 365 : 30)),
      status: row.status,
      created_at: row.created_at,
      org_name: row.organizations?.name || null,
    }));

    return new Response(JSON.stringify({ requests }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    console.error(error);
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
