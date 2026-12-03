import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

type AuthorizationResult =
  | {
    ok: true;
    client: SupabaseClient;
    userClient: SupabaseClient;
    userId: string;
    role: string;
  }
  | { ok: false; status: number; error: string };

export async function authorizeOrganizationMember(
  req: Request,
  organizationId: string,
  allowedRoles?: readonly string[],
): Promise<AuthorizationResult> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Missing Supabase environment variables");
    return { ok: false, status: 500, error: "Server configuration error" };
  }

  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "unauthenticated" };
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: userResult, error: authError } = await userClient.auth.getUser();
  if (authError || !userResult.user) {
    return { ok: false, status: 401, error: "unauthenticated" };
  }

  const client = createClient(supabaseUrl, serviceRoleKey);
  const { data: membership, error: membershipError } = await client
    .from("organization_members")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", userResult.user.id)
    .maybeSingle();
  if (membershipError) throw membershipError;
  if (!membership || (allowedRoles && !allowedRoles.includes(membership.role))) {
    return { ok: false, status: 403, error: "forbidden" };
  }

  return {
    ok: true,
    client,
    userClient,
    userId: userResult.user.id,
    role: membership.role,
  };
}
