import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const { token } = await req.json() as { token?: string };
    if (!token) return new Response(JSON.stringify({ error: "missing token" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: reqRow } = await admin.from("organization_deletion_requests").select("id, organization_id, expires_at").eq("token", token).maybeSingle();
    if (!reqRow) return new Response(JSON.stringify({ error: "invalid token" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    if (new Date(reqRow.expires_at) < new Date()) return new Response(JSON.stringify({ error: "token expired" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Require the caller to be an authenticated organization owner
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: mem } = await admin.from("organization_members").select("role,user_id").eq("organization_id", reqRow.organization_id).eq("user_id", userRes.user.id).maybeSingle();
    if (!mem || mem.role !== "owner") {
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // Call the cascade delete RPC as service role (caller has been verified as owner)
    const { error: rpcErr } = await admin.rpc("delete_organization_cascade", { org_id: reqRow.organization_id });
    if (rpcErr) throw rpcErr;

    // Remove request row and ensure it was removed
    const { data: delData, error: delErr } = await admin.from("organization_deletion_requests").delete().eq("id", reqRow.id).select("id");
    if (delErr) console.error("Failed to remove deletion request row:", delErr);
    if (!delData || (Array.isArray(delData) && delData.length === 0)) console.warn("Deletion request row was not removed", reqRow.id);

    return new Response(JSON.stringify({ ok: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
