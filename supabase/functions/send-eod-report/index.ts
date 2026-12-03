import { authorizeOrganizationMember } from "../_shared/organization-auth.ts";
import {
  corsHeaders,
  EMAIL_PRIMARY,
  EMAIL_BORDER,
  emailButtonHtml,
  emailHeaderHtml,
  emailMetricCard,
  emailShell,
  escapeHtml,
  fmtFrom,
  money,
  sendEmail,
} from "../_shared/email.ts";

interface Body {
  organizationId: string;
  date?: string; // YYYY-MM-DD, defaults to today (org tz best-effort)
  recipients?: string[]; // override; otherwise owner email
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  try {
    const body = (await req.json()) as Body;
    if (!body?.organizationId) {
      return new Response(JSON.stringify({ error: "organizationId required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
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

    const { data: org } = await supabase
      .from("organizations").select("id,name").eq("id", body.organizationId).maybeSingle();
    if (!org) {
      return new Response(JSON.stringify({ error: "org not found" }), {
        status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: settings } = await supabase
      .from("organization_settings")
      .select("business_name,email,currency,locale,timezone")
      .eq("organization_id", body.organizationId).maybeSingle();

    // Sensitive settings (contains tenant resend key and sender email)
    const { data: settingsSensitive } = await supabase
      .from("organization_settings_sensitive")
      .select("resend_api_key,resend_api_key_verified,sender_email,sender_name,reply_to_email,logo_url")
      .eq("organization_id", body.organizationId).maybeSingle();

    const cur = settings?.currency || "NGN";
    const today = body.date || new Date().toISOString().slice(0, 10);
    const start = `${today}T00:00:00`;
    const end = `${today}T23:59:59`;
    const longDate = new Date(today + "T12:00:00").toLocaleDateString("en-GB", {
      weekday: "long", day: "2-digit", month: "long", year: "numeric",
    });
    const tz = settings?.timezone || "UTC";
    const displayTime = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });

    // Sales - scoped to this organization
    const { data: paid } = await supabase
      .from("orders")
      .select("id,total_amount,subtotal,tax,discount,payment_method,created_at,branch_name,created_by")
      .eq("organization_id", body.organizationId)
      .eq("status", "PAID").gte("created_at", start).lte("created_at", end);

    const orders = paid || [];
    const totalSales = orders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
    const totalSub = orders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    const totalTax = orders.reduce((s, o) => s + Number(o.tax || 0), 0);
    const totalDiscount = orders.reduce((s, o) => s + Number(o.discount || 0), 0);
    const cashSales = orders.filter((o) => o.payment_method === "CASH")
      .reduce((s, o) => s + Number(o.total_amount || 0), 0);

    // Payment breakdown
    const breakdown = new Map<string, { count: number; total: number }>();
    for (const o of orders) {
      const k = (o.payment_method || "OTHER").toUpperCase();
      const cur = breakdown.get(k) || { count: 0, total: 0 };
      cur.count += 1;
      cur.total += Number(o.total_amount || 0);
      breakdown.set(k, cur);
    }

    // COGS estimate (org-scoped)
    const orderIds = orders.map((o) => o.id);
    let cogs = 0;
    if (orderIds.length) {
      const { data: items } = await supabase
        .from("order_items").select("order_id,quantity,product_id")
        .eq("organization_id", body.organizationId)
        .in("order_id", orderIds);
      const productIds = Array.from(new Set((items || []).map((i: any) => i.product_id).filter(Boolean)));
      const costMap = new Map<string, number>();
      if (productIds.length) {
        const { data: prods } = await supabase.from("products")
          .select("id,cost_price")
          .eq("organization_id", body.organizationId)
          .in("id", productIds);
        for (const p of prods || []) costMap.set(p.id as string, Number(p.cost_price) || 0);
      }
      for (const it of items || []) {
        cogs += (Number(it.quantity) || 0) * (costMap.get(it.product_id as string) || 0);
      }
    }

    const grossProfit = totalSub - cogs;
    const margin = totalSales > 0 ? (grossProfit / totalSales) * 100 : 0;

    // Top products for the day (fallback simple aggregate)
    let topProductsHtml = "";
    if (orderIds.length) {
      const { data: topItems } = await supabase
        .from("order_items")
        .select("product:products(name), sum_qty")
        .in("order_id", orderIds);
      // Prefer RPC if available, but handle absence with try/catch
      let useList: any[] = [];
      try {
        const { data: topAgg } = await supabase.rpc("top_products_for_orders", { _order_ids: orderIds });
        useList = topAgg || [];
      } catch (_err) {
        useList = [];
      }
      if (useList && useList.length) {
        topProductsHtml = '<h2 style="margin:24px 0 8px;font-size:15px;line-height:1.4;color:#302a3b;">Top products</h2>' +
          '<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-top:12px;">' +
          '<thead><tr><th align="left" style="padding:6px 0;color:#64748b;font-weight:600;">Product</th><th align="right" style="padding:6px 0;color:#64748b;font-weight:600;">Qty</th></tr></thead><tbody>' +
          useList.slice(0,5).map((p: any) => `\n<tr><td style="padding:8px 0;border-bottom:1px solid #f1f3f5;">${escapeHtml(p.name)}</td><td style="padding:8px 0;text-align:right;font-variant-numeric:tabular-nums;">${p.qty}</td></tr>`).join('') +
          '</tbody></table>';
      }
    }

    // New debts today (org-scoped)
    const { data: debts } = await supabase
      .from("customer_debts").select("total_debt,remaining_balance,created_at,status")
      .eq("organization_id", body.organizationId)
      .gte("created_at", start).lte("created_at", end);
    const newDebt = (debts || []).reduce((s, d) => s + Number(d.total_debt || 0), 0);
    const outstandingNew = (debts || []).reduce((s, d) => s + Number(d.remaining_balance || 0), 0);

    // Send only to organization owners/managers; never honor caller-supplied recipients.
    const { data: members, error: membersError } = await supabase
      .from("organization_members")
      .select("user_id, invited_email, role")
      .eq("organization_id", body.organizationId)
      .in("role", ["owner", "manager"]);
    if (membersError) throw membersError;

    const resolved = new Set<string>();
    for (const member of members ?? []) {
      if (member?.invited_email) resolved.add(String(member.invited_email));
      if (member?.user_id) {
        const { data: userData, error: userErr } = await supabase.auth.admin.getUserById(member.user_id);
        if (userErr) throw userErr;
        if (userData?.user?.email) resolved.add(userData.user.email);
      }
    }
    const recipients = [...resolved];
    if (settings?.email && !resolved.has(settings.email)) recipients.push(settings.email);
    if (!recipients.length) {
      return new Response(JSON.stringify({ error: "no recipients" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const businessName = settings?.business_name || org.name;
    const brand = EMAIL_PRIMARY;

    const breakdownRows = Array.from(breakdown.entries()).map(([k, v]) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid ${EMAIL_BORDER};">${escapeHtml(k)}</td>
        <td style="padding:10px 0;border-bottom:1px solid ${EMAIL_BORDER};text-align:right;">${v.count}</td>
        <td style="padding:10px 0;border-bottom:1px solid ${EMAIL_BORDER};text-align:right;font-variant-numeric:tabular-nums;font-weight:600;">${money(v.total, cur)}</td>
      </tr>`).join("") || `<tr><td colspan="3" style="padding:14px 0;color:#777183;text-align:center;">No paid orders.</td></tr>`;

    const headerHtml = emailHeaderHtml(businessName, `End of day · ${longDate}`, brand);
    const profitColor = grossProfit >= 0 ? brand : "#b42318";
    const metricRows = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>${emailMetricCard("Net sales", money(totalSales, cur), `${orders.length} ${orders.length === 1 ? "order" : "orders"}`, brand)}${emailMetricCard("Gross profit", money(grossProfit, cur), `${margin.toFixed(1)}% margin`, profitColor)}</tr>
        <tr>${emailMetricCard("Cash collected", money(cashSales, cur))}${emailMetricCard("New credit issued", money(newDebt, cur), `${money(outstandingNew, cur)} still outstanding`, newDebt > 0 ? "#b42318" : "#201a2b")}</tr>
      </table>`;

    const bodyHtml = `
      <p style="margin:0 0 18px;color:#625b70;font-size:13px;line-height:1.5;">${escapeHtml(longDate)} · ${escapeHtml(displayTime)} · ${orders.length} ${orders.length === 1 ? "order" : "orders"}</p>
      ${metricRows}
      <h2 style="margin:24px 0 8px;font-size:15px;line-height:1.4;color:#302a3b;">Money breakdown</h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;line-height:1.5;">
        <tr><td style="color:#625b70;padding:7px 0;">Subtotal</td><td align="right" style="font-variant-numeric:tabular-nums;">${money(totalSub, cur)}</td></tr>
        <tr><td style="color:#625b70;padding:7px 0;">Tax collected</td><td align="right" style="font-variant-numeric:tabular-nums;">${money(totalTax, cur)}</td></tr>
        <tr><td style="color:#625b70;padding:7px 0;">Discounts</td><td align="right" style="font-variant-numeric:tabular-nums;">−${money(totalDiscount, cur)}</td></tr>
        <tr><td style="color:#625b70;padding:7px 0;">Cost of goods sold</td><td align="right" style="font-variant-numeric:tabular-nums;">−${money(cogs, cur)}</td></tr>
        <tr><td style="padding:10px 0 0;font-weight:700;border-top:1px solid ${EMAIL_BORDER};">Estimated profit</td><td align="right" style="padding:10px 0 0;font-weight:700;color:${profitColor};font-variant-numeric:tabular-nums;border-top:1px solid ${EMAIL_BORDER};">${money(grossProfit, cur)}</td></tr>
      </table>
      <h2 style="margin:24px 0 8px;font-size:15px;line-height:1.4;color:#302a3b;">Payment methods</h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;line-height:1.5;">
        <thead><tr>
          <th align="left" style="color:#716b7d;font-weight:700;padding:7px 0;border-bottom:1px solid ${EMAIL_BORDER};">Method</th>
          <th align="right" style="color:#716b7d;font-weight:700;padding:7px 0;border-bottom:1px solid ${EMAIL_BORDER};">Orders</th>
          <th align="right" style="color:#716b7d;font-weight:700;padding:7px 0;border-bottom:1px solid ${EMAIL_BORDER};">Total</th>
        </tr></thead>
        <tbody>${breakdownRows}</tbody>
      </table>
      ${emailButtonHtml("https://tapkobo.ignitekraft.com/eod", "Open EOD dashboard", brand)}
      ${topProductsHtml}
    `;

    const fallbackLink = "https://tapkobo.ignitekraft.com/eod";
    const footer = `<tr><td style="padding:16px 28px;border-top:1px solid ${EMAIL_BORDER};color:#777183;font-size:12px;line-height:1.5;">
        You're receiving this because you're an owner/manager on ${escapeHtml(businessName)}.<br/>
      Powered by <b style="color:${brand};">Stallo</b>.
      <div style="margin-top:10px;font-size:12px;color:#777183;">If the button doesn't work, copy this link into your browser: <a href="${fallbackLink}" style="color:${brand};">${fallbackLink}</a></div>
      <div style="margin-top:10px;font-size:12px;color:#777183;">© 2026 Stallo. All rights reserved.</div>
      </td></tr>`;

    const html = emailShell({
      preheader: `EOD ${longDate} - Sales ${money(totalSales, cur)} · Profit ${money(grossProfit, cur)}`,
      headerHtml,
      bodyHtml,
      brandColor: brand,
      footerHtml: footer,
    });
    const subject = `EOD · ${businessName} · ${longDate}`;

    // Allow forcing a send (bypass dedupe) for testing/diagnostics
    const forceSend = !!(body as any)?.force;
    // Prevent duplicate EOD sends for the same organization+date (only consider prior successful sends)
    try {
      if (!forceSend) {
        const { data: existing } = await supabase.from('email_log')
          .select('id')
          .eq('organization_id', body.organizationId)
          .eq('kind', 'eod')
          .eq('status', 'sent')
          .like('provider_id', `${body.organizationId}|${today}%`)
          .limit(1)
          .maybeSingle();
        if (existing) {
          return new Response(JSON.stringify({ ok: false, alreadySent: true, message: 'EOD already sent for this date' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      }
    } catch (_e) {
      // ignore check on error and proceed to send
    }

    const results: any[] = [];
    // Prefer tenant's verified Resend API key when available; otherwise use
    // the global backend key. This avoids 403s caused by unverified platform
    // domains when tenants have their own verified keys.
    const tenantApiKey = (settingsSensitive as any)?.resend_api_key_verified ? (settingsSensitive as any)?.resend_api_key : undefined;

    for (const to of recipients) {
      let providerId = ""; let errMsg: string | null = null;
      try {
        // EOD reports are always sent by Stallo via the platform Resend key
        // Use verified fallback FROM for Stallo (TENANT_FALLBACK_FROM_EMAIL or IGNITEKRAFT_FROM_EMAIL)
        const fallbackFrom = Deno.env.get("TENANT_FALLBACK_FROM_EMAIL") || Deno.env.get("IGNITEKRAFT_FROM_EMAIL") || "noreply@tapkobo.ignitekraft.com";
        const fallbackName = Deno.env.get("IGNITEKRAFT_FROM_NAME") || "Stallo";
        const fromAddr = fmtFrom(fallbackName, fallbackFrom);

        // Set the mail Date header to the organization's local time so mail
        // client header timestamps align with the body display time.
        // Use a proper RFC-1123 UTC Date header so mail clients interpret it
        // consistently while the body shows the org-local time.
        const mailDate = new Date().toUTCString();
        const r = await sendEmail({
          from: fromAddr,
          to,
          subject,
          html,
          tags: [{ name: "kind", value: "eod" }],
          apiKey: tenantApiKey,
          headers: { Date: mailDate },
        });
        providerId = r.id;
      } catch (e) {
        errMsg = (e as Error).message;
      }
      await supabase.from("email_log").insert({
        organization_id: body.organizationId,
        kind: "eod",
        recipient: to,
        subject,
        status: errMsg ? "failed" : "sent",
        provider_id: errMsg ? `${body.organizationId}|${today}` : `${body.organizationId}|${today}|${providerId}`,
        error: errMsg,
      });
      results.push({ to, ok: !errMsg, error: errMsg });
    }

    return new Response(JSON.stringify({ ok: true, results, totalSales, orders: orders.length }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
