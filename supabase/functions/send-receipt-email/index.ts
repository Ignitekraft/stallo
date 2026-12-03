import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";
import {
  appUrl,
  corsHeaders,
  emailButtonHtml,
  emailHeaderHtml,
  escapeHtml,
  money,
  resolveTenantSender,
  sendEmail,
  fmtFrom,
} from "../_shared/email.ts";

interface ReceiptItem {
  name: string;
  variation?: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

interface Body {
  organizationId: string;
  orderId: string;
  recipientEmail: string;
  customerName?: string;
  branchName?: string;
  paymentMethod?: string;
  status?: string;
  createdAt?: string;
  items: ReceiptItem[];
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  amountOwed?: number;
  currency?: string;
}

const RECEIPT_BRAND = "#00FEE0";
const RECEIPT_TINT = "#e8f5f2";
const RECEIPT_BORDER = "#d8e8e4";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  try {
    const input = (await req.json()) as Body;
    if (!input?.organizationId || !input?.orderId || typeof input.recipientEmail !== "string") {
      return new Response(JSON.stringify({ error: "missing fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const authorization = await authorizeOrganizationMember(req, input.organizationId);
    if (!authorization.ok) {
      return new Response(JSON.stringify({ error: authorization.error }), {
        status: authorization.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const supabase = authorization.client;
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select(`
        id, organization_id, status, branch_name, payment_method, source_channel, created_at,
        subtotal, tax, discount, total_amount,
        customer:customers(name,email),
        items:order_items(quantity,unit_price,subtotal,product:products(name,variation))
      `)
      .eq("id", input.orderId)
      .eq("organization_id", input.organizationId)
      .maybeSingle();
    if (orderError) throw orderError;
    if (!order) {
      return new Response(JSON.stringify({ error: "Order not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!["PAID", "DEBT"].includes(order.status)) {
      return new Response(JSON.stringify({ error: "A receipt is available only for completed orders" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const customer = Array.isArray(order.customer) ? order.customer[0] : order.customer;
    if (!customer?.email || customer.email.toLowerCase() !== input.recipientEmail.toLowerCase()) {
      return new Response(JSON.stringify({ error: "Recipient must match the order customer" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Idempotency: skip if we've already logged a sent receipt for this order
    const { data: existing, error: existingError } = await supabase
      .from("email_log")
      .select("id")
      .eq("kind", "receipt")
      .eq("organization_id", input.organizationId)
      .like("provider_id", `${input.orderId}|%`)
      .eq("status", "sent")
      .limit(1)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing) {
      return new Response(JSON.stringify({ ok: true, deduped: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: settings, error: settingsError } = await supabase
      .from("organization_settings")
      .select(
        "business_name,sender_email,sender_name,sender_domain_verified,reply_to_email,email,receipt_footer,tax_label,currency,resend_api_key,resend_api_key_verified,auto_send_email_receipt",
      )
      .eq("organization_id", input.organizationId)
      .maybeSingle();
    if (settingsError) throw settingsError;
    if (settings?.auto_send_email_receipt !== true) {
      return new Response(JSON.stringify({ ok: true, skipped: "auto_send_disabled" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let amountOwed = 0;
    if (order.status === "DEBT") {
      const { data: debt, error: debtError } = await supabase
        .from("customer_debts")
        .select("remaining_balance")
        .eq("organization_id", input.organizationId)
        .eq("order_id", input.orderId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (debtError) throw debtError;
      amountOwed = Number(debt?.remaining_balance ?? 0);
    }

    const body: Body = {
      ...input,
      recipientEmail: customer.email,
      customerName: customer.name ?? undefined,
      branchName: order.branch_name,
      paymentMethod: order.payment_method ?? undefined,
      status: order.status,
      createdAt: order.created_at,
      items: (order.items ?? []).map((item: any) => {
        const product = Array.isArray(item.product) ? item.product[0] : item.product;
        return {
          name: product?.name ?? "Item",
          variation: product?.variation ?? undefined,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unit_price),
          subtotal: Number(item.subtotal),
        };
      }),
      subtotal: Number(order.subtotal),
      tax: Number(order.tax),
      discount: Number(order.discount),
      total: Number(order.total_amount),
      amountOwed,
      currency: settings?.currency || "NGN",
    };

    const sender = resolveTenantSender(settings as any);
    const tenantKey = (settings as any)?.resend_api_key as string | null | undefined;
    const verifiedTenantKey = (settings as any)?.resend_api_key_verified ? tenantKey : undefined;
    const tenantFrom = verifiedTenantKey && (settings?.sender_email || settings?.email)
      ? fmtFrom(settings?.sender_name || settings?.business_name || "Your Receipt", settings?.sender_email || settings?.email)
      : sender.from;
    const businessName = settings?.business_name || "Your business";
    const brand = RECEIPT_BRAND;
    const cur = body.currency || "NGN";
    const owed = Number(body.amountOwed || 0);
    const configuredTaxLabel = String(settings?.tax_label ?? "VAT").trim().toUpperCase();
    const taxLabel = configuredTaxLabel === "TAX"
      ? "Tax amount"
      : `${escapeHtml(configuredTaxLabel || "VAT")} amount`;
    const saleSource = sourceChannelLabel(order.source_channel);
    const paymentMethod = body.paymentMethod?.replace(/_/g, " ") || "Not specified";

    const itemsHtml = body.items.map((it) => `
      <tr>
        <td style="padding:14px 0;border-bottom:1px solid ${RECEIPT_BORDER};">
          <div style="font-size:14px;line-height:1.4;font-weight:700;color:#101010;">${escapeHtml(it.name)}</div>
          ${it.variation ? `<div style="margin-top:3px;color:#68736f;font-size:12px;">${escapeHtml(it.variation)}</div>` : ""}
          <div style="margin-top:4px;color:${brand};font-size:12px;">${it.quantity} × ${money(it.unitPrice, cur)}</div>
        </td>
        <td style="padding:14px 0;border-bottom:1px solid ${RECEIPT_BORDER};text-align:right;font-variant-numeric:tabular-nums;font-weight:700;color:#101010;">${money(it.subtotal, cur)}</td>
      </tr>`).join("");

    const receiptUrl = appUrl(`/receipt/${body.orderId}`);
    const receiptReference = body.orderId.slice(0, 8).toUpperCase();
    const headerHtml = emailHeaderHtml(businessName, "Purchase receipt", brand);

    const bodyHtml = `
      <p style="margin:0 0 8px;color:${brand};font-size:11px;line-height:1.4;font-weight:700;letter-spacing:.1em;text-transform:uppercase;">
        Receipt #${receiptReference}
      </p>
      <h1 style="margin:0 0 7px;color:#101010;font-size:24px;line-height:1.25;">Thanks${body.customerName ? `, ${escapeHtml(body.customerName)}` : ""}.</h1>
      <p style="margin:0 0 20px;color:#59645f;font-size:14px;line-height:1.6;">
        Here are the details of your purchase from ${escapeHtml(businessName)}.
      </p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;background:${RECEIPT_TINT};border:1px solid ${RECEIPT_BORDER};border-radius:12px;">
        <tr><td style="padding:18px 20px;">
          <div style="color:#59645f;font-size:11px;line-height:1.4;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Sale total</div>
          <div style="margin-top:5px;color:${brand};font-size:27px;line-height:1.25;font-weight:700;font-variant-numeric:tabular-nums;">${money(body.total, cur)}</div>
          ${owed > 0 ? `<div style="margin-top:7px;color:#a12622;font-size:13px;font-weight:700;">Amount outstanding: ${money(owed, cur)}</div>` : ""}
        </td></tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;line-height:1.5;">
        <thead><tr>
          <th align="left" style="padding:8px 0;border-bottom:1px solid ${RECEIPT_BORDER};color:#68736f;font-size:11px;letter-spacing:.08em;text-transform:uppercase;">Purchase</th>
          <th align="right" style="padding:8px 0;border-bottom:1px solid ${RECEIPT_BORDER};color:#68736f;font-size:11px;letter-spacing:.08em;text-transform:uppercase;">Amount</th>
        </tr></thead>
        <tbody>${itemsHtml || `<tr><td colspan="2" style="padding:16px 0;color:#59645f;">No item details available.</td></tr>`}</tbody>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;font-size:13px;line-height:1.5;">
        <tr><td style="padding:6px 0;color:#59645f;">Subtotal</td><td align="right" style="padding:6px 0;font-variant-numeric:tabular-nums;">${money(body.subtotal, cur)}</td></tr>
        <tr><td style="padding:6px 0;color:#59645f;">${taxLabel}</td><td align="right" style="padding:6px 0;font-variant-numeric:tabular-nums;">${money(body.tax, cur)}</td></tr>
        ${Number(body.discount) ? `<tr><td style="padding:6px 0;color:#59645f;">Discount</td><td align="right" style="padding:6px 0;font-variant-numeric:tabular-nums;">−${money(body.discount, cur)}</td></tr>` : ""}
        <tr><td style="padding:12px 0 0;border-top:1px solid ${RECEIPT_BORDER};font-size:15px;font-weight:700;">Total</td><td align="right" style="padding:12px 0 0;border-top:1px solid ${RECEIPT_BORDER};color:${brand};font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;">${money(body.total, cur)}</td></tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;border-top:1px solid ${RECEIPT_BORDER};">
        <tr>
          <td valign="top" style="padding:14px 12px 0 0;">
            <div style="color:#68736f;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Sale source</div>
            <div style="margin-top:4px;color:#101010;font-size:13px;">${escapeHtml(saleSource)}</div>
          </td>
          <td valign="top" style="padding:14px 0 0 12px;">
            <div style="color:#68736f;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Payment method</div>
            <div style="margin-top:4px;color:#101010;font-size:13px;">${escapeHtml(paymentMethod)}</div>
          </td>
        </tr>
      </table>
      ${emailButtonHtml(receiptUrl, "View or print receipt", brand)}
      ${settings?.receipt_footer ? `<p style="margin:20px 0 0;padding-top:14px;border-top:1px solid ${RECEIPT_BORDER};color:#68736f;font-size:12px;line-height:1.5;">${escapeHtml(settings.receipt_footer)}</p>` : ""}
    `;

    const footerHtml = `<tr><td style="padding:18px 28px;border-top:1px solid ${RECEIPT_BORDER};color:#59645f;font-size:12px;line-height:1.6;">
      <strong style="color:#101010;">From ${escapeHtml(businessName)}${body.branchName ? ` · ${escapeHtml(body.branchName)}` : ""}</strong><br/>
      Thank you for your purchase.${sender.source === "fallback" ? ` Receipt email sent with Stallo.` : ""}
    </td></tr>`;

    const preheader = `Purchase receipt from ${businessName} · ${money(body.total, cur)}`;
    const html = `<!doctype html>
      <html lang="en">
      <head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title></title></head>
      <body style="margin:0;padding:0;background:#f4f7f6;font-family:Arial,Helvetica,sans-serif;color:#101010;">
        <div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f7f6;">
          <tr><td align="center" style="padding:28px 12px;">
            <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid ${RECEIPT_BORDER};border-radius:12px;overflow:hidden;">
              ${headerHtml}
              <tr><td style="padding:26px 28px;color:#101010;font-size:14px;line-height:1.6;">${bodyHtml}</td></tr>
              ${footerHtml}
            </table>
          </td></tr>
        </table>
      </body></html>`;

    const subject = owed > 0
      ? `Your purchase receipt · ${money(body.total, cur)} (${money(owed, cur)} outstanding)`
      : `Your purchase receipt · ${money(body.total, cur)}`;

    let providerId = "";
    let errMsg: string | null = null;
    try {
      const r = await sendEmail({
        from: tenantFrom,
        to: body.recipientEmail,
        subject,
        html,
        replyTo: sender.replyTo,
        tags: [{ name: "kind", value: "receipt" }],
        apiKey: verifiedTenantKey,
      });
      providerId = r.id;
    } catch (e) {
      errMsg = (e as Error).message;
    }

    await supabase.from("email_log").insert({
      organization_id: body.organizationId,
      kind: "receipt",
      recipient: body.recipientEmail,
      subject,
      status: errMsg ? "failed" : "sent",
      provider_id: errMsg ? body.orderId : `${body.orderId}|${providerId}`,
      error: errMsg,
    });

    if (errMsg) {
      return new Response(JSON.stringify({ error: errMsg }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, id: providerId, sender: sender.source }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

function sourceChannelLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = {
    POS: "Offline Store",
    ONLINE: "Online Store (Website)",
    WHATSAPP: "WhatsApp",
    FACEBOOK: "Facebook",
    INSTAGRAM: "Instagram",
    TIKTOK: "TikTok",
    PHYSICAL_OFFICE: "In person",
    ONLINE_BOOKING: "Online booking",
  };
  if (!value) return "Offline Store";
  return labels[value] ?? value.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}
