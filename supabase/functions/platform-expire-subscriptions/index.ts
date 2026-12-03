import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (authHeader.startsWith("Bearer ")) {
      const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
      const { data: userRes } = await userClient.auth.getUser();
      if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const body = await req.json().catch(() => ({}));
    const organizationId = body?.organization_id as string | undefined;

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    let query = admin.from("organizations").select("id, plan, expires_at, subscription_status");
    if (organizationId) query = query.eq("id", organizationId);
    const { data: orgs, error } = await query;
    if (error) throw error;

    const expired = [] as string[];
    const now = new Date();

    for (const org of orgs ?? []) {
      if (!org.expires_at || org.plan === "free") continue;
      if (new Date(org.expires_at).getTime() <= now.getTime()) {
        const { error: updateErr } = await admin.from("organizations").update({
          plan: "free",
          subscription_status: "expired",
          expires_at: null,
          billing_period: "monthly",
        }).eq("id", org.id);
        if (!updateErr) expired.push(org.id);
      }
    }

    return new Response(JSON.stringify({ ok: true, expired }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
