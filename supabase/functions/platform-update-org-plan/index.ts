import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders, EMAIL_PRIMARY, emailHeaderHtml, emailMetricCard, emailShell, escapeHtml, resolveTenantSender, sendEmail } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await req.json().catch(() => ({}));
    const organization_id = body?.organization_id as string | undefined;
    const plan = body?.plan as string | undefined;
    const subscription_status = body?.subscription_status as string | undefined;
    const request_id = body?.request_id as string | undefined;
    const set_request_status = body?.set_request_status as string | undefined;
    let billing_period = (body?.billing_period as string | undefined) || "monthly";
    let duration_days = Number(body?.duration_days ?? (billing_period === "annual" ? 365 : 30));

    if (!organization_id || !plan) return new Response(JSON.stringify({ error: "missing organization_id or plan" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    if (request_id) {
      const { data: requestRow, error: requestErr } = await admin.from("platform_subscription_requests")
        .select("billing_period, duration_days")
        .eq("id", request_id)
        .maybeSingle();

      if (!requestErr && requestRow) {
        billing_period = (requestRow.billing_period as string | undefined) || billing_period;
        duration_days = Number(requestRow.duration_days ?? duration_days);
      }
    }

    if (plan === "free") {
      billing_period = "monthly";
      duration_days = 0;
    }

    const { data: isAdmin } = await admin.from("platform_admins").select("user_id").eq("user_id", userRes.user.id).maybeSingle();
    if (!isAdmin) return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const expires_at = plan === "free" ? null : new Date(Date.now() + duration_days * 24 * 60 * 60 * 1000).toISOString();
    const update: Record<string, any> = {
      plan,
      subscription_status: plan === "free" ? (subscription_status || "inactive") : (subscription_status || "active"),
      billing_period: plan === "free" ? "monthly" : billing_period,
      expires_at,
    };

    if (plan !== "free" && (!duration_days || duration_days <= 0)) {
      return new Response(JSON.stringify({ error: "duration_days must be greater than zero for paid plans" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { data: org, error: orgErr } = await admin.from("organizations").update(update).eq("id", organization_id).select().single();
    if (orgErr) throw orgErr;

    if (request_id && set_request_status) {
      await admin.from("platform_subscription_requests").update({ status: set_request_status, updated_at: new Date().toISOString() }).eq("id", request_id);
    }

    try {
      const { data: members } = await admin
        .from("organization_members")
        .select("user_id, invited_email, role")
        .eq("organization_id", organization_id);

      const recipientSet = new Set<string>();
      for (const member of members ?? []) {
        const invitedEmail = member?.invited_email ? String(member.invited_email).trim() : "";
        if (invitedEmail) recipientSet.add(invitedEmail);

        if (member?.user_id) {
          const { data: userData, error: userErr } = await admin.auth.admin.getUserById(member.user_id);
          if (!userErr && userData?.user?.email) recipientSet.add(userData.user.email);
        }
      }

      const { data: settings } = await admin
        .from("organization_settings")
        .select("business_name, sender_email, sender_name, sender_domain_verified, reply_to_email, email")
        .eq("organization_id", organization_id)
        .maybeSingle();

      if (settings?.email) recipientSet.add(String(settings.email).trim());
      if (settings?.reply_to_email) recipientSet.add(String(settings.reply_to_email).trim());

      const emails = [...recipientSet].filter((val): val is string => Boolean(val && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)));
      if (emails.length > 0) {
        const sender = resolveTenantSender(settings as any);
        const subject = `Your ${plan} plan is now active`;
        const accessUntil = expires_at
          ? new Date(expires_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
          : "No expiry";
        const billingLabel = billing_period === "annual" ? "Annual" : "Monthly";
        const html = emailShell({
          preheader: `Your ${plan} plan is now active`,
          headerHtml: emailHeaderHtml(org.name || "Your organization", "Subscription update", EMAIL_PRIMARY),
          brandColor: EMAIL_PRIMARY,
          bodyHtml: `
            <h1 style="margin:0 0 8px;color:#201a2b;font-size:21px;line-height:1.3;">Your ${escapeHtml(plan)} plan is active</h1>
            <p style="margin:0 0 14px;color:#625b70;font-size:14px;line-height:1.6;">Your organization has been updated. Here are the current access details.</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
              ${emailMetricCard("Billing period", escapeHtml(billingLabel))}
              ${emailMetricCard("Access until", escapeHtml(accessUntil), undefined, EMAIL_PRIMARY)}
            </tr></table>
            <p style="margin:14px 0 0;color:#625b70;font-size:13px;line-height:1.6;">Thanks for choosing Stallo. We're here to help your business run smoothly.</p>
          `,
        });
        await sendEmail({ from: sender.from, to: emails, subject, html, replyTo: sender.replyTo, tags: [{ name: "kind", value: "plan_upgrade" }] });
      } else {
        console.warn("No valid organization email recipients found for plan upgrade notification", { organization_id, plan });
      }
    } catch (notifyErr) {
      console.error("Plan upgrade email failed:", notifyErr);
    }

    await admin.from("admin_actions").insert({
      organization_id,
      performed_by: userRes.user.id,
      action_type: "plan_update",
      details: { plan, subscription_status: subscription_status ?? org.subscription_status ?? null, billing_period, duration_days, expires_at, request_id: request_id ?? null },
    });

    return new Response(JSON.stringify({ ok: true, organization: org }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    console.error(error);
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
