import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const body = await req.json();
    const { organization_id } = body as { organization_id?: string };
    if (!organization_id) return new Response(JSON.stringify({ error: "missing organization_id" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Verify caller is owner
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: mem } = await admin.from("organization_members").select("role,user_id").eq("organization_id", organization_id).eq("user_id", userRes.user.id).maybeSingle();
    if (!mem || mem.role !== "owner") return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Perform cascade delete via RPC
    const { error: rpcErr } = await admin.rpc("delete_organization_cascade", { org_id: organization_id });
    if (rpcErr) throw rpcErr;

    // Confirm organization row was removed
    const { data: orgRow, error: orgErr } = await admin.from("organizations").select("id").eq("id", organization_id).maybeSingle();
    if (orgErr) console.error("Failed to verify organization delete:", orgErr);
    const deleted = !orgRow;

    // Log admin action
    const { error: logErr } = await admin.from("admin_actions").insert({ organization_id, performed_by: userRes.user.id, action_type: "delete_organization", details: { method: "admin_delete", deleted } });
    if (logErr) console.error("Failed to record admin delete action:", logErr);

    return new Response(JSON.stringify({ ok: true, deleted }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
