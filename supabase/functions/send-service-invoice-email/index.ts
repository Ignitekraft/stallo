import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";
import {
  corsHeaders,
  EMAIL_BORDER,
  EMAIL_PRIMARY,
  emailHeaderHtml,
  emailShell,
  escapeHtml,
  fmtFrom,
  money,
  resolveTenantSender,
  sendEmail,
} from "../_shared/email.ts";

interface Body {
  organizationId: string;
  invoiceId: string;
  recipientEmail: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const body = await req.json() as Body;
    if (!body?.organizationId || !body.invoiceId || typeof body.recipientEmail !== "string") {
      return new Response(JSON.stringify({ error: "organizationId, invoiceId, and recipientEmail are required" }), {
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
    const { data: invoice, error: invoiceError } = await supabase
      .from("service_invoices")
      .select("id,organization_id,customer_name,customer_email,status,total_amount,paid_amount,due_at,created_at,expected_payment_method,service_invoice_items(description,quantity,unit_price,amount)")
      .eq("id", body.invoiceId)
      .eq("organization_id", body.organizationId)
      .maybeSingle();
    if (invoiceError) throw invoiceError;
    if (!invoice) {
      return new Response(JSON.stringify({ error: "Service invoice not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!invoice.customer_email || invoice.customer_email.toLowerCase() !== body.recipientEmail.toLowerCase()) {
      return new Response(JSON.stringify({ error: "Recipient must match the service invoice customer" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (invoice.status === "draft" || invoice.status === "cancelled") {
      return new Response(JSON.stringify({ error: "This service invoice cannot be emailed" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: settings, error: settingsError } = await supabase
      .from("organization_settings")
      .select("business_name,sender_email,sender_name,sender_domain_verified,reply_to_email,email,phone,currency,resend_api_key,resend_api_key_verified")
      .eq("organization_id", body.organizationId)
      .maybeSingle();
    if (settingsError) throw settingsError;

    const sender = resolveTenantSender(settings as any);
    const tenantKey = (settings as any)?.resend_api_key as string | null | undefined;
    const verifiedTenantKey = (settings as any)?.resend_api_key_verified ? tenantKey : undefined;
    const tenantFrom = verifiedTenantKey && (settings?.sender_email || settings?.email)
      ? fmtFrom(settings?.sender_name || settings?.business_name || "Your account", settings?.sender_email || settings?.email)
      : sender.from;
    const businessName = settings?.business_name || "Your business";
    const currency = settings?.currency || "NGN";
    const total = Number(invoice.total_amount || 0);
    const paid = Number(invoice.paid_amount || 0);
    const balance = Math.max(0, total - paid);
    const invoiceNumber = invoice.id.slice(0, 8).toUpperCase();
    const dueDate = invoice.due_at
      ? new Date(invoice.due_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
      : "Due on receipt";
    const items = (invoice.service_invoice_items ?? []).map((item: any) => `
      <tr>
        <td style="padding:11px 0;border-bottom:1px solid ${EMAIL_BORDER};color:#302a3b;">
          <div style="font-weight:600;">${escapeHtml(item.description)}</div>
          <div style="margin-top:3px;color:#777183;font-size:12px;">${Number(item.quantity)} × ${money(Number(item.unit_price), currency)}</div>
        </td>
        <td align="right" style="padding:11px 0;border-bottom:1px solid ${EMAIL_BORDER};color:#302a3b;font-weight:600;font-variant-numeric:tabular-nums;">${money(Number(item.amount), currency)}</td>
      </tr>`).join("");

    const html = emailShell({
      preheader: `Service invoice #${invoiceNumber} from ${businessName} · ${money(balance, currency)} due`,
      headerHtml: emailHeaderHtml(businessName, "Service invoice", EMAIL_PRIMARY),
      brandColor: EMAIL_PRIMARY,
      footerHtml: `<tr><td style="padding:16px 28px;border-top:1px solid ${EMAIL_BORDER};color:#777183;font-size:12px;line-height:1.5;">Questions about this invoice? Reply to this email${settings?.phone ? ` or call ${escapeHtml(settings.phone)}` : ""}.<br/>Sent by ${escapeHtml(businessName)}${sender.source === "fallback" ? " via Stallo" : ""}.</td></tr>`,
      bodyHtml: `
        <h1 style="margin:0 0 6px;color:#201a2b;font-size:21px;line-height:1.3;">Service invoice</h1>
        <p style="margin:0 0 18px;color:#625b70;font-size:14px;line-height:1.6;">Hello ${escapeHtml(invoice.customer_name)}, here are the details of your invoice from ${escapeHtml(businessName)}.</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:18px;border:1px solid ${EMAIL_BORDER};border-radius:10px;background:#f5f3ff;">
          <tr><td style="padding:14px 16px;color:#625b70;font-size:12px;line-height:1.6;">
            <strong style="color:#302a3b;">Invoice #${invoiceNumber}</strong><br/>
            Issued ${new Date(invoice.created_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}<br/>
            Due ${escapeHtml(dueDate)}
          </td></tr>
        </table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;line-height:1.5;">
          <thead><tr>
            <th align="left" style="padding:8px 0;border-bottom:1px solid ${EMAIL_BORDER};color:#716b7d;font-size:11px;letter-spacing:.07em;text-transform:uppercase;">Description</th>
            <th align="right" style="padding:8px 0;border-bottom:1px solid ${EMAIL_BORDER};color:#716b7d;font-size:11px;letter-spacing:.07em;text-transform:uppercase;">Amount</th>
          </tr></thead>
          <tbody>${items}</tbody>
        </table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;font-size:13px;line-height:1.5;">
          <tr><td style="padding:5px 0;color:#625b70;">Invoice total</td><td align="right" style="font-variant-numeric:tabular-nums;">${money(total, currency)}</td></tr>
          <tr><td style="padding:5px 0;color:#625b70;">Paid</td><td align="right" style="font-variant-numeric:tabular-nums;">${money(paid, currency)}</td></tr>
          <tr><td style="padding:10px 0 0;border-top:1px solid ${EMAIL_BORDER};color:#302a3b;font-size:15px;font-weight:700;">Balance due</td><td align="right" style="padding:10px 0 0;border-top:1px solid ${EMAIL_BORDER};color:${EMAIL_PRIMARY};font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;">${money(balance, currency)}</td></tr>
        </table>
        ${invoice.expected_payment_method ? `<p style="margin:16px 0 0;color:#625b70;font-size:13px;line-height:1.6;">Expected payment method: <strong style="color:#302a3b;">${escapeHtml(invoice.expected_payment_method.replace(/_/g, " "))}</strong></p>` : ""}
      `,
    });

    const subject = `Service invoice #${invoiceNumber} from ${businessName}`;
    let providerId = "";
    let errorMessage: string | null = null;
    try {
      const result = await sendEmail({
        from: tenantFrom,
        to: invoice.customer_email,
        subject,
        html,
        replyTo: sender.replyTo,
        tags: [{ name: "kind", value: "service-invoice" }],
        apiKey: verifiedTenantKey,
      });
      providerId = result.id;
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }

    await supabase.from("email_log").insert({
      organization_id: body.organizationId,
      kind: "service_invoice",
      recipient: invoice.customer_email,
      subject,
      status: errorMessage ? "failed" : "sent",
      provider_id: errorMessage ? invoice.id : `${invoice.id}|${providerId}`,
      error: errorMessage,
    });

    if (errorMessage) {
      return new Response(JSON.stringify({ error: errorMessage }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, id: providerId, sender: sender.source }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Service invoice email failed:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Could not send service invoice" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});