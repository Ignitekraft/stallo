import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";
import {
  corsHeaders,
  EMAIL_PRIMARY,
  EMAIL_TINT,
  emailHeaderHtml,
  emailShell,
  escapeHtml,
  money,
  resolveTenantSender,
  sendEmail,
  fmtFrom,
} from "../_shared/email.ts";

interface Body {
  organizationId: string;
  debtId: string;
  recipientEmail: string;
  customerName?: string;
  amountOwed: number;
  dueDate?: string | null;
  currency?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const body = (await req.json()) as Body;
    if (!body?.organizationId || !body?.debtId || typeof body.recipientEmail !== "string" || !body.recipientEmail) {
      return new Response(JSON.stringify({ error: "missing fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const authorization = await authorizeOrganizationMember(req, body.organizationId);
    if (!authorization.ok) {
      return new Response(JSON.stringify({ error: authorization.error }), {
        status: authorization.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = authorization.client;
    const { data: debt, error: debtError } = await supabase
      .from("customer_debts")
      .select("organization_id,remaining_balance,due_date,status,customer:customers(name,email)")
      .eq("id", body.debtId)
      .eq("organization_id", body.organizationId)
      .maybeSingle();
    if (debtError) throw debtError;
    if (!debt) {
      return new Response(JSON.stringify({ error: "Debt not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const customer = Array.isArray(debt.customer) ? debt.customer[0] : debt.customer;
    if (!customer?.email || customer.email.toLowerCase() !== body.recipientEmail.toLowerCase()) {
      return new Response(JSON.stringify({ error: "Recipient must match the debt customer" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (debt.status === "PAID" || Number(debt.remaining_balance) <= 0) {
      return new Response(JSON.stringify({ error: "Debt has no remaining balance" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { data: settings } = await supabase
      .from("organization_settings")
      .select("business_name,sender_email,sender_name,sender_domain_verified,reply_to_email,email,phone,currency,resend_api_key,resend_api_key_verified")
      .eq("organization_id", body.organizationId)
      .maybeSingle();

    const sender = resolveTenantSender(settings as any);
    const tenantKey = (settings as any)?.resend_api_key as string | null | undefined;
    const tenantFrom = tenantKey && (settings?.sender_email || settings?.email)
      ? fmtFrom(settings?.sender_name || settings?.business_name || "Your account", settings?.sender_email || settings?.email)
      : sender.from;
    const businessName = settings?.business_name || "Your account";
    const brand = EMAIL_PRIMARY;
    const amountOwed = Number(debt.remaining_balance);
    const currency = settings?.currency || "NGN";
    const due = debt.due_date
      ? new Date(debt.due_date).toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" })
      : "as soon as possible";

    const headerHtml = emailHeaderHtml(businessName, "Payment reminder", brand);
    const bodyHtml = `
      <h1 style="margin:0 0 8px;color:#201a2b;font-size:21px;line-height:1.3;">A friendly reminder about your balance</h1>
      <p style="margin:0 0 18px;color:#625b70;font-size:14px;line-height:1.6;">Hi${customer.name ? ` ${escapeHtml(customer.name)}` : ""}, our records show an outstanding balance with ${escapeHtml(businessName)}.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;border:1px solid #e9e3f3;border-radius:10px;background:${EMAIL_TINT};">
        <tr><td style="padding:18px 20px;">
          <div style="color:#716b7d;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Outstanding balance</div>
          <div style="margin-top:5px;color:${brand};font-size:27px;line-height:1.25;font-weight:700;font-variant-numeric:tabular-nums;">${money(amountOwed, currency)}</div>
          <div style="margin-top:5px;color:#625b70;font-size:13px;">Due ${escapeHtml(due)}</div>
        </td></tr>
      </table>
      <p style="margin:0;color:#625b70;font-size:14px;line-height:1.6;">If you have already paid or would like to discuss a payment arrangement, please contact us.</p>
      ${settings?.phone ? `<p style="margin:14px 0 0;color:#302a3b;font-size:14px;">Contact: ${escapeHtml(settings.phone)}</p>` : ""}
    `;
    const html = emailShell({
      preheader: `Outstanding balance ${money(amountOwed, currency)} - ${businessName}`,
      headerHtml,
      bodyHtml,
      brandColor: brand,
      footerHtml: `<tr><td style="padding:16px 28px;border-top:1px solid #eef0f3;color:#8b95a1;font-size:12px;">Sent by ${escapeHtml(businessName)}${sender.source === "fallback" ? " via Ignitekraft" : ""}.</td></tr>`,
    });
    const subject = `Payment reminder - ${money(amountOwed, currency)} owed`;

    let providerId = "";
    let errMsg: string | null = null;
    try {
        const r = await sendEmail({
          from: tenantFrom,
        to: customer.email,
        subject,
        html,
        replyTo: sender.replyTo,
        tags: [{ name: "kind", value: "debt-reminder" }],
          apiKey: (settings as any)?.resend_api_key ?? undefined,
      });
      providerId = r.id;
    } catch (e) {
      errMsg = (e as Error).message;
    }

    await supabase.from("email_log").insert({
      organization_id: body.organizationId,
      kind: "debt_reminder",
      recipient: customer.email,
      subject,
      status: errMsg ? "failed" : "sent",
      provider_id: errMsg ? body.debtId : `${body.debtId}|${providerId}`,
      error: errMsg,
    });

    if (errMsg) {
      return new Response(JSON.stringify({ error: errMsg }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, sender: sender.source }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
