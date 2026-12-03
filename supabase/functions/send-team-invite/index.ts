import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  appUrl,
  corsHeaders,
  EMAIL_PRIMARY,
  EMAIL_TINT,
  emailButtonHtml,
  emailHeaderHtml,
  emailShell,
  escapeHtml,
  resolveTenantSender,
  sendEmail,
  fmtFrom,
} from "../_shared/email.ts";

interface Body {
  inviteId: string;
  action: "send" | "resend";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }
  try {
    const { inviteId, action } = (await req.json()) as Body;
    if (!inviteId || !["send", "resend"].includes(action)) {
      return new Response(JSON.stringify({ error: "missing inviteId" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify the caller is an authenticated org manager/owner via their JWT
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Service-role client to load the invite (bypass RLS for the lookup,
    // but we'll re-check the caller's permission below).
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: invite, error: invErr } = await admin
      .from("organization_invites")
      .select("id, email, role, token, organization_id, expires_at, accepted_at, revoked_at")
      .eq("id", inviteId)
      .maybeSingle();
    if (invErr || !invite) {
      return new Response(JSON.stringify({ error: "invite not found" }), {
        status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (invite.accepted_at || invite.revoked_at || new Date(invite.expires_at) <= new Date()) {
      return new Response(JSON.stringify({ error: "invite is no longer active" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const permissionAction = action === "send" ? "create" : "edit";
    const { data: canSend, error: permissionError } = await userClient.rpc("has_org_permission", {
      _user_id: userRes.user.id,
      _organization_id: invite.organization_id,
      _area: "team_access",
      _action: permissionAction,
    });
    if (permissionError) {
      console.error("Failed to verify team invite permission:", permissionError);
      return new Response(JSON.stringify({ error: "could not verify invite permission" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!canSend) {
      return new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: org } = await admin
      .from("organizations").select("name").eq("id", invite.organization_id).maybeSingle();
    const { data: settings } = await admin
      .from("organization_settings")
      .select("business_name,sender_email,sender_name,sender_domain_verified,reply_to_email,email,resend_api_key,resend_api_key_verified")
      .eq("organization_id", invite.organization_id)
      .maybeSingle();

    const sender = resolveTenantSender(settings as any);
    const businessName = settings?.business_name || org?.name || "Your team";
    const brand = EMAIL_PRIMARY;
    let acceptUrl = appUrl(`/accept-invite?token=${encodeURIComponent(invite.token)}`);
    // Ensure absolute URL so mail clients render buttons reliably when
    // APP_PUBLIC_URL is not configured in env.
    if (acceptUrl && acceptUrl.startsWith("/")) {
      acceptUrl = `https://tapkobo.ignitekraft.com${acceptUrl}`;
    }
    const roleLabels: Record<string, string> = {
      owner: "Owner",
      manager: "Manager",
      cashier: "Cashier",
      staff: "Team member",
      supervisor: "Supervisor",
      operations_manager: "Operations manager",
      sales_associate: "Sales associate",
      inventory_manager: "Inventory manager",
      accountant: "Accountant",
      hr_manager: "HR manager",
      auditor: "Auditor",
      customer_support: "Customer support",
    };
    const roleLabel = roleLabels[invite.role] ?? "Team member";

    const headerHtml = emailHeaderHtml(businessName, "Team invitation", brand);
    const bodyHtml = `
      <h1 style="margin:0 0 8px;color:#201a2b;font-size:21px;line-height:1.3;">You're invited to join ${escapeHtml(businessName)}</h1>
      <p style="margin:0 0 18px;color:#625b70;font-size:14px;line-height:1.6;">You have been invited to join the workspace as ${escapeHtml(roleLabel)}.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e9e3f3;border-radius:10px;background:${EMAIL_TINT};">
        <tr><td style="padding:14px 16px;">
          <div style="color:#716b7d;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Workspace role</div>
          <div style="margin-top:5px;color:${brand};font-size:16px;font-weight:700;">${escapeHtml(roleLabel)}</div>
        </td></tr>
      </table>
      ${emailButtonHtml(acceptUrl, "Accept invitation", brand)}
      <p style="margin:20px 0 6px;color:#625b70;font-size:13px;line-height:1.5;">Or copy this link into your browser:</p>
      <p style="margin:0;color:${brand};font-size:12px;line-height:1.5;word-break:break-all;">${escapeHtml(acceptUrl)}</p>
      <p style="margin:18px 0 0;padding-top:14px;border-top:1px solid #e9e3f3;color:#777183;font-size:12px;line-height:1.6;">
        This invitation expires ${new Date(invite.expires_at).toLocaleDateString()}. If you weren't expecting it, you can safely ignore this email.
      </p>
    `;
    const footerHtml = `<tr><td style="padding:16px 28px;border-top:1px solid #e9e3f3;color:#777183;font-size:12px;line-height:1.5;">Sent from Stallo on behalf of ${escapeHtml(businessName)}.</td></tr>`;

    const html = emailShell({
      preheader: `Join ${businessName} on Stallo`,
      headerHtml, bodyHtml, footerHtml, brandColor: brand,
    });

    // Invites should always be sent from Stallo infrastructure to avoid
    // tenant-level API key restrictions. Use the org's reply-to so
    // recipients can reply to the business directly. Use a concise
    // platform display name rather than "on behalf of" since the body
    // already explains the business name.
    const fallbackFromName = Deno.env.get("IGNITEKRAFT_FROM_NAME") || "Stallo";
    const stalloVerifiedEmail = "noreply@tapkobo.ignitekraft.com";
    const stalloFrom = fmtFrom(fallbackFromName, stalloVerifiedEmail);

    const subject = `You're invited to join ${businessName} on Stallo`;

    try {
      const r = await sendEmail({
        from: stalloFrom,
        to: invite.email,
        subject,
        html,
        text: `You're invited to join ${businessName} on Stallo

You have been invited as ${roleLabel} and can join the workspace with one click.

Accept your invitation:
${acceptUrl}

This invite expires on ${new Date(invite.expires_at).toLocaleDateString()}.
If you weren't expecting this email, you can safely ignore it.`,
        replyTo: sender.replyTo,
        tags: [{ name: "kind", value: "team_invite" }],
      });

      // Log success in email_log for diagnostics/audit
      try {
        await admin.from("email_log").insert({
          organization_id: invite.organization_id,
          kind: "team_invite",
          recipient: invite.email,
          subject,
          status: "sent",
          provider_id: `${invite.organization_id}|${r.id}`,
        });
      } catch (_e) {
        // non-fatal logging error — continue
        console.error("failed to write email_log for team_invite", _e);
      }

      return new Response(JSON.stringify({ ok: true, id: r.id }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (e) {
      const msg = (e as Error).message || String(e);
      console.error("send-team-invite sendEmail error:", msg);

      // Record failure in email_log so we can inspect provider error messages
      try {
        await admin.from("email_log").insert({
          organization_id: invite.organization_id,
          kind: "team_invite",
          recipient: invite.email,
          subject,
          status: "failed",
          error: msg,
        });
      } catch (_e) {
        console.error("failed to write email_log for team_invite after error", _e);
      }

      return new Response(JSON.stringify({ ok: false, error: msg }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
