import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { appUrl, corsHeaders, EMAIL_BORDER, EMAIL_PRIMARY, emailButtonHtml, emailHeaderHtml, emailShell, escapeHtml, resolveTenantSender, sendEmail } from "../_shared/email.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: userRes } = await userClient.auth.getUser();
    if (!userRes?.user) return new Response(JSON.stringify({ error: "unauthenticated" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Parse body to get organization_id; require explicit org id from caller
    const reqBody = await req.json().catch(() => ({}));
    const orgIdFromBody = reqBody?.organization_id as string | undefined;
    if (!orgIdFromBody) return new Response(JSON.stringify({ error: "missing organization_id in request body" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Verify caller is owner for the provided organization
    const { data: mem } = await admin
      .from("organization_members")
      .select("user_id, role, organization_id")
      .eq("user_id", userRes.user.id)
      .eq("organization_id", orgIdFromBody)
      .maybeSingle();
    if (!mem || mem.role !== "owner") {
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const orgId = mem.organization_id;
    // Find owner email(s) — find all owners for the org and their emails
    const { data: owners } = await admin
      .from("organization_members")
      .select("user_id")
      .eq("organization_id", orgId)
      .eq("role", "owner");

    const ownerIds = (owners ?? []).map((o: any) => o.user_id);
    if (!ownerIds.length) return new Response(JSON.stringify({ error: "no owner found" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: userList, error: userListErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (userListErr) throw userListErr;

    const users = (userList?.users ?? []).filter((u) => ownerIds.includes(u.id)).map((u) => ({ id: u.id, email: u.email ?? null }));

    // Fallback: organization_settings.email
    const { data: settings } = await admin
      .from("organization_settings")
      .select("business_name, email")
      .eq("organization_id", orgId)
      .maybeSingle();

    const token = crypto.getRandomValues(new Uint8Array(16)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");

    // Insert deletion request
    const { data: insData, error: insErr } = await admin
      .from("organization_deletion_requests")
      .insert({ organization_id: orgId, token, requested_by: userRes.user.id })
      .select()
      .single();
    if (insErr) throw insErr;

    // Record admin action for audit trail
    const { error: logErr } = await admin.from("admin_actions").insert({ organization_id: orgId, performed_by: userRes.user.id, action_type: "request_delete", details: { token } });
    if (logErr) console.error("Failed to record admin deletion request action:", logErr);

    // Compose email to owners (or fallback to org email)
    const confirmUrl = appUrl(`/confirm-delete?token=${encodeURIComponent(token)}`);
    const businessName = settings?.business_name || (await admin.from("organizations").select("name").eq("id", orgId).maybeSingle()).data?.name || "Your team";
    const brand = EMAIL_PRIMARY;
    const headerHtml = emailHeaderHtml(businessName, "Security confirmation", brand);
    const bodyHtml = `
      <h1 style="margin:0 0 8px;color:#201a2b;font-size:21px;line-height:1.3;">Confirm organization deletion</h1>
      <p style="margin:0 0 18px;color:#625b70;font-size:14px;line-height:1.6;">A deletion was requested for <strong>${escapeHtml(businessName)}</strong> by ${escapeHtml(userRes.user.email || "an organization owner")}.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #f1d2b8;border-radius:9px;background:#fff8f1;">
        <tr><td style="padding:13px 15px;color:#8a3c19;font-size:13px;line-height:1.55;"><strong>Important:</strong> Deleting this organization is permanent and cannot be undone.</td></tr>
      </table>
      ${emailButtonHtml(confirmUrl, "Confirm deletion", brand)}
      <p style="margin:18px 0 5px;color:#625b70;font-size:12px;">This confirmation link expires in 48 hours. If you did not request this, ignore this email.</p>
      <p style="margin:14px 0 0;padding-top:12px;border-top:1px solid ${EMAIL_BORDER};color:#777183;font-size:12px;line-height:1.5;">Or copy this link into your browser:<br/><span style="word-break:break-all;color:${brand};">${escapeHtml(confirmUrl)}</span></p>
    `;
    const footerHtml = `<tr><td style="padding:16px 28px;border-top:1px solid ${EMAIL_BORDER};color:#777183;font-size:12px;line-height:1.5;">Security notice for ${escapeHtml(businessName)} · Stallo</td></tr>`;

    const html = emailShell({ preheader: `Confirm deletion for ${businessName}`, headerHtml, bodyHtml, footerHtml, brandColor: brand });

    const recipients = (users ?? []).map((u: any) => u.email).filter(Boolean);
    if (recipients.length === 0 && settings?.email) recipients.push(settings.email);

    if (recipients.length === 0) {
      return new Response(JSON.stringify({ error: "no recipients found" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const r = await sendEmail({ from: resolveTenantSender(settings as any).from, to: recipients.join(","), subject: `Confirm deletion for ${businessName}`, html, replyTo: resolveTenantSender(settings as any).replyTo, tags: [{ name: "kind", value: "delete_request" }] });

    return new Response(JSON.stringify({ ok: true, sent_to: recipients }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
