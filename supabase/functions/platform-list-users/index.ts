import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "GET") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // Verify platform admin
    const { data: isAdmin } = await admin.from("platform_admins").select("user_id").eq("user_id", userRes.user.id).maybeSingle();
    if (!isAdmin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Return auth users paired with their actual organization membership and current plan metadata.
    const { data: authUsers, error: authUsersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (authUsersError) throw authUsersError;

    const { data: memberships, error: membershipsError } = await admin
      .from("organization_members")
      .select("user_id, organization_id, display_name, role")
      .order("created_at", { ascending: false });
    if (membershipsError) throw membershipsError;

    const { data: organizations, error: organizationsError } = await admin
      .from("organizations")
      .select("id, name, plan, subscription_status, expires_at, billing_period");
    if (organizationsError) throw organizationsError;

    const orgById = new Map((organizations ?? []).map((org: any) => [org.id, org]));
    const memberMap = new Map<string, any>();
    for (const member of memberships ?? []) {
      const key = member.user_id as string;
      if (!memberMap.has(key)) memberMap.set(key, member);
    }

    const users = (authUsers?.users ?? []).map((user) => {
      const membership = memberMap.get(user.id) ?? null;
      const org = membership ? orgById.get(membership.organization_id) ?? null : null;

      return {
        user_id: user.id,
        id: user.id,
        email: user.email ?? null,
        display_name: membership?.display_name ?? null,
        created_at: user.created_at ?? new Date().toISOString(),
        org_id: org?.id ?? null,
        org_name: org?.name ?? null,
        plan: org?.plan ?? "free",
        subscription_status: org?.subscription_status ?? "active",
        expires_at: org?.expires_at ?? null,
        billing_period: org?.billing_period ?? "monthly",
        memberships: membership ? [{
          organization_id: membership.organization_id,
          role: membership.role,
          org_name: org?.name ?? null,
          plan: org?.plan ?? "free",
          subscription_status: org?.subscription_status ?? "active",
          expires_at: org?.expires_at ?? null,
          billing_period: org?.billing_period ?? "monthly",
        }] : [],
      };
    });

    return new Response(JSON.stringify({ users }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
