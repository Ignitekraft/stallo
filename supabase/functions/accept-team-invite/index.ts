import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface Body {
  token: string;
  password?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const { token, password } = (await req.json()) as Body;
    if (!token) return json(400, { error: "Missing token" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    
    if (!supabaseUrl || !serviceRoleKey) {
      console.error("Missing Supabase environment variables");
      return json(500, { error: "Server configuration error" });
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);

    // Look up invite
    const { data: invite, error: invErr } = await admin
      .from("organization_invites")
      .select("id, email, role, access_profile_id, organization_id, accepted_at, revoked_at, expires_at")
      .eq("token", token)
      .maybeSingle();
    if (invErr) {
      console.error("Error looking up invite:", invErr);
      return json(404, { error: "Invite not found" });
    }
    if (!invite) return json(404, { error: "Invite not found" });
    if (invite.accepted_at) return json(400, { error: "Invite already used" });
    if (invite.revoked_at) return json(400, { error: "Invite revoked" });
    if (new Date(invite.expires_at) < new Date()) return json(400, { error: "Invite expired" });

    let invitePermissions: Record<string, unknown> = {};
    if (invite.access_profile_id) {
      const { data: profile, error: profileError } = await admin
        .from("organization_access_profiles")
        .select("permissions")
        .eq("id", invite.access_profile_id)
        .eq("organization_id", invite.organization_id)
        .maybeSingle();
      if (profileError) {
        console.error("Error looking up invite access profile:", profileError);
        return json(500, { error: "Could not load invite access settings" });
      }
      if (profile?.permissions && typeof profile.permissions === "object" && !Array.isArray(profile.permissions)) {
        invitePermissions = profile.permissions as Record<string, unknown>;
      }
    }

    // Check if a user with this email already exists.
    // listUsers doesn't filter by email server-side; we page through a small range.
    let existingId: string | null = null;
    try {
      const { data: list, error: listErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
      if (listErr) {
        console.error("Error listing users:", listErr);
      } else if (list) {
        const target = invite.email.toLowerCase();
        existingId = list.users.find((u) => (u.email || "").toLowerCase() === target)?.id ?? null;
        // Fallback search if not in first page
        if (!existingId && list.users.length === 200) {
          for (let p = 2; p <= 10 && !existingId; p++) {
            const { data: more, error: moreErr } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
            if (moreErr) {
              console.error("Error listing users page", p, moreErr);
              break;
            }
            if (!more?.users.length) break;
            existingId = more.users.find((u) => (u.email || "").toLowerCase() === target)?.id ?? null;
          }
        }
      }
    } catch (e) {
      console.error("Error checking existing user:", e);
      // Continue with creating new user if lookup fails
    }

    let userId = existingId;
    let createdAccount = false;

    if (!userId) {
      if (!password || password.length < 6) {
        return json(400, { error: "Please choose a password (min 6 characters)." });
      }
      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email: invite.email,
        password,
        email_confirm: true,
        user_metadata: { invited: true },
      });
      if (cErr) {
        console.error("Error creating user:", cErr);
        return json(400, { error: cErr.message || "Could not create account" });
      }
      if (!created?.user) {
        return json(400, { error: "Could not create account" });
      }
      userId = created.user.id;
      createdAccount = true;
    }

    // Add membership (idempotent)
    const { error: memErr } = await admin
      .from("organization_members")
      .upsert(
        {
          organization_id: invite.organization_id,
          user_id: userId,
          role: invite.role,
          invited_email: invite.email,
          access_profile_id: null,
          permission_overrides: invitePermissions,
        },
        { onConflict: "organization_id,user_id" },
      );
    if (memErr) {
      console.error("Error adding membership:", memErr);
      return json(500, { error: memErr.message });
    }

    // Mark invite accepted
    const { error: updateErr } = await admin
      .from("organization_invites")
      .update({ accepted_at: new Date().toISOString(), accepted_by: userId })
      .eq("id", invite.id);
    
    if (updateErr) {
      console.error("Error marking invite accepted:", updateErr);
      // Continue anyway - membership was added successfully
    }

    return json(200, {
      ok: true,
      email: invite.email,
      createdAccount,
      alreadyExisted: !createdAccount,
    });
  } catch (e) {
    const errMsg = (e as Error).message || String(e);
    console.error("accept-team-invite error:", errMsg);
    return json(500, { error: "An error occurred while processing your invite. Please try again." });
  }
});
