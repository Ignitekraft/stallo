import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await req.json().catch(() => ({}));
    const organization_id = body?.organization_id as string | undefined;
    const requested_plan = body?.requested_plan as string | undefined;
    const payer_name = body?.payer_name as string | undefined;
    const payment_reference = body?.payment_reference as string | undefined;
    const amount = body?.amount as string | undefined;
    const billing_period = (body?.billing_period as string | undefined) || "monthly";
    const duration_days = Number(body?.duration_days ?? (billing_period === "annual" ? 365 : 30));

    if (!organization_id || !requested_plan || !payer_name || !payment_reference || !amount) {
      return new Response(JSON.stringify({ error: "missing parameters" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: canCreateRequest, error: permissionError } = await userClient.rpc("has_org_permission", {
      _user_id: userRes.user.id,
      _organization_id: organization_id,
      _area: "pricing",
      _action: "create",
    });
    if (permissionError) {
      console.error("Failed to verify pricing request permission:", permissionError);
      return new Response(JSON.stringify({ error: "could not verify permission" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (!canCreateRequest) {
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { data, error } = await admin
      .from("platform_subscription_requests")
      .insert({
        organization_id,
        requested_plan,
        payer_name,
        payment_reference,
        amount,
        billing_period,
        duration_days,
        status: "pending",
      })
      .select()
      .single();

    if (error) throw error;

    await admin.from("admin_actions").insert({
      organization_id,
      performed_by: userRes.user.id,
      action_type: "subscription_request",
      details: { requested_plan, payer_name, payment_reference, amount, billing_period, duration_days },
    });

    return new Response(JSON.stringify({ ok: true, request: data }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    console.error(error);
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
