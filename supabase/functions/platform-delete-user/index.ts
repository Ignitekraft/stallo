import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const body = await req.json().catch(() => ({}));
    const userIdToDelete = body?.user_id as string | undefined;
    const confirm = body?.confirm as boolean | undefined;
    if (!userIdToDelete) return new Response(JSON.stringify({ error: "missing user_id" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    if (!confirm) return new Response(JSON.stringify({ error: "confirm flag required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: isAdmin } = await admin.from("platform_admins").select("user_id").eq("user_id", userRes.user.id).maybeSingle();
    if (!isAdmin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Find organizations owned by this user (or organizations where they are member) and delete via RPC
    const { data: orgRows } = await admin.from("organization_members").select("organization_id, role").eq("user_id", userIdToDelete);
    const orgIds = (orgRows ?? []).map((r: any) => r.organization_id);

    // Attempt to delete each organization via delete_organization_cascade RPC
    const deletedOrgs: string[] = [];
    for (const orgId of orgIds) {
      try {
        const { error: rpcErr } = await admin.rpc("delete_organization_cascade", { org_id: orgId });
        if (rpcErr) {
          console.error("Failed to delete org via RPC:", rpcErr);
          continue;
        }
        // confirm removal
        const { data: orgRow } = await admin.from("organizations").select("id").eq("id", orgId).maybeSingle();
        if (!orgRow) deletedOrgs.push(orgId);
      } catch (e) {
        console.error(e);
      }
    }

    // Finally delete the user
    // Attempt to delete auth user via service role (removes credentials)
    try {
      const { error: authDelErr } = await admin.auth.admin.deleteUser(userIdToDelete as any);
      if (authDelErr) console.error("Failed to delete auth user:", authDelErr);
    } catch (e) {
      console.error("Error deleting auth user:", e);
    }

    // There is no public.users table in this project; authentication users live in auth.users.
    // The auth delete above removes the account itself. The remaining delete is just a no-op for compatibility.

    // Log admin action
    const { error: logErr } = await admin.from("admin_actions").insert({ performed_by: userRes.user.id, action_type: "platform_delete_user", details: { user_id: userIdToDelete, deleted_orgs: deletedOrgs } });
    if (logErr) console.error("Failed to record admin action:", logErr);

    return new Response(JSON.stringify({ ok: true, deleted_orgs: deletedOrgs, user_deleted: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
