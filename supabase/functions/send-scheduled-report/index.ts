import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { appUrl, corsHeaders, EMAIL_PRIMARY, emailButtonHtml, emailHeaderHtml, emailMetricCard, emailShell, escapeHtml, fmtFrom, sendEmail } from "../_shared/email.ts";

interface Body {
  organizationId: string;
  kind: "inventory-alert" | "dead-stock" | "profitability-monthly" | "customer-weekly" | "cashier-monthly";
  date?: string;
  recipients?: string[];
  debug?: boolean;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

  const scheduledSecret = Deno.env.get("SCHEDULED_REPORT_SECRET");
  if (scheduledSecret) {
    const authHeader = req.headers.get("authorization") || "";
    const cronHeader = req.headers.get("x-scheduled-secret") || "";
    const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : cronHeader;
    if (provided !== scheduledSecret) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
  }

  try {
    const body = (await req.json()) as Body;
    if (!body?.organizationId || !body?.kind) return new Response(JSON.stringify({ error: "organizationId and kind required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: org } = await supabase.from("organizations").select("id,name").eq("id", body.organizationId).maybeSingle();
    if (!org) return new Response(JSON.stringify({ error: "org not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    // Basic recipients logic (owners/managers). Real member accounts may not
    // have an invited_email value, so resolve both invited emails and auth user emails.
    let recipients = body.recipients || [];
    if (!recipients.length) {
      const { data: members } = await supabase
        .from("organization_members")
        .select("user_id, invited_email, role")
        .eq("organization_id", body.organizationId)
        .in("role", ["owner", "manager"]);

      const resolved = new Set<string>();
      for (const member of members ?? []) {
        if (member?.invited_email) resolved.add(String(member.invited_email));
        if (member?.user_id) {
          const { data: userData, error: userErr } = await supabase.auth.admin.getUserById(member.user_id);
          if (!userErr && userData?.user?.email) resolved.add(userData.user.email);
        }
      }
      recipients = [...resolved];
    }
    recipients = Array.from(new Set(recipients.filter(Boolean)));
    if (!recipients.length) return new Response(JSON.stringify({ error: "no recipients" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const settingsRes = await supabase.from("organization_settings").select("business_name,logo_url,email").eq("organization_id", body.organizationId).maybeSingle();
    const settings = settingsRes.data || {};

    // Build simple template variants depending on kind
    let subject = "";
    let htmlBody = "";
    const businessName = settings.business_name || org.name;
    const dateText = body.date || new Date().toISOString().slice(0,10);

    const brand = EMAIL_PRIMARY;
    const assetMeta = "/__l5e/assets-v1/8ab94429-57bf-4b2b-8527-222ec9b83e84/tapkobo-nav-logo.png";
    const basePublic = (Deno.env.get("APP_PUBLIC_URL") || "https://tapkobo.ignitekraft.com").replace(/\/+$/, "");
    const platformLogoUrl = `${basePublic}${assetMeta.startsWith("/") ? assetMeta : "/" + assetMeta}`;
    const explicitLogoDataUri = Deno.env.get("STALLO_LOGO_DATA_URI") ?? Deno.env.get("TAPKOBO_LOGO_DATA_URI") ?? Deno.env.get("DASHPOS_LOGO_DATA_URI");
    let logoHtml = "";
    let logoFetchUsedDataUri = false;
    let logoFetchOk = false;
    let logoDataUriPreview: string | null = null;
    if (explicitLogoDataUri) {
      logoHtml = `<div style="text-align:center;margin-bottom:12px;"><img src="${escapeHtml(explicitLogoDataUri)}" alt="${escapeHtml(businessName)}" style="height:38px;object-fit:contain;display:block;margin:0 auto;"/></div>`;
      logoFetchUsedDataUri = true;
      logoFetchOk = true;
      logoDataUriPreview = explicitLogoDataUri.slice(0, 200);
    } else {
      try {
        const resp = await fetch(platformLogoUrl);
        logoFetchOk = resp.ok;
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          const b64 = Buffer.from(buf).toString("base64");
          const ct = resp.headers.get("content-type") || "image/png";
          const dataUri = `data:${ct};base64,${b64}`;
          logoHtml = `<div style="text-align:center;margin-bottom:12px;"><img src="${dataUri}" alt="${escapeHtml(businessName)}" style="height:38px;object-fit:contain;display:block;margin:0 auto;"/></div>`;
          logoFetchUsedDataUri = true;
          logoDataUriPreview = dataUri.slice(0, 200);
        }
      } catch (_e) {
        logoFetchUsedDataUri = false;
        logoFetchOk = false;
      }
    }

    // We only send combined inventory-alert + dead-stock report now.
    // Treat both 'inventory-alert' and 'dead-stock' as the same combined report.
    const debugMode = !!(body as any).debug;
    // declare diagnostics variables in outer scope so we can return them below
    let lowCount = 0;
    let deadList: any[] = [];
    if (body.kind === "inventory-alert" || body.kind === "dead-stock") {
      subject = `⚠️ Inventory & Dead Stock · ${businessName}`;
      try {
        const { data: prods } = await supabase.from('products').select('id').eq('organization_id', body.organizationId);
        const pids = (prods || []).map((p: any) => p.id).filter(Boolean);
        const productSet = new Set(pids);

        if (pids.length) {
          const { data: lowAll } = await supabase.from('low_stock_alerts').select('product_id,sku,name,branch_name,current_stock,reorder_point').limit(500);
          const lowRows = (lowAll || []).filter((r: any) => productSet.has(r.product_id));
          lowCount = lowRows.length;
        }
      } catch (_err) {
        lowCount = 0;
      }

      const lowText = lowCount > 0 ? `You have <strong>${lowCount}</strong> items running low on stock.` : "No low stock items detected today.";

      try {
        const { data: prods } = await supabase.from('products').select('id').eq('organization_id', body.organizationId);
        const pids = (prods || []).map((p: any) => p.id).filter(Boolean);
        const productSet = new Set(pids);

        try {
          const { data: pv } = await supabase.from('product_velocity').select('product_id,name,total_stock,days_since_movement').limit(200);
          const matched = (pv || []).filter((r: any) => productSet.has(r.product_id) && (r.days_since_movement === null || Number(r.days_since_movement) >= 30));
          deadList = matched.slice(0, 5).map((r: any) => ({ name: r.name, total_stock: r.total_stock, days_since_movement: r.days_since_movement }));
        } catch (_e) {
          deadList = [];
        }

      } catch (_e) {
        deadList = [];
      }

      const alertCount = lowCount + deadList.length;
      const summaryHtml = `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          ${emailMetricCard("Low stock", String(lowCount), lowCount > 0 ? "Items need attention" : "No items below threshold", lowCount > 0 ? "#b42318" : brand)}
          ${emailMetricCard("Dead stock", String(deadList.length), deadList.length > 0 ? "Products need review" : "No dead stock found", brand)}
        </tr></table>
      `;

      const deadRows = deadList.length
        ? `<ul style="margin:8px 0 0 18px;color:#374151;">${deadList.slice(0, 5).map((d: any) => `<li style="margin-top:6px;">${escapeHtml(d.name)} — ${d.total_stock} in stock</li>`).join('')}</ul>`
        : `<p style="color:#56636f; margin:8px 0 0;">No dead-stock items detected for the selected threshold.</p>`;

      htmlBody = `
        <table width="100%" cellpadding="0" cellspacing="0">
        <p style="margin:0 0 8px;color:#625b70;font-size:13px;line-height:1.5;">${escapeHtml(dateText)} · ${alertCount} alerts to review</p>
        ${summaryHtml}
        <h2 style="margin:22px 0 7px;color:#302a3b;font-size:15px;line-height:1.4;">Inventory overview</h2>
        <p style="margin:0;color:#625b70;font-size:14px;line-height:1.6;">${lowText} Review the details below and update reorder plans as needed.</p>
        <h2 style="margin:22px 0 7px;color:#302a3b;font-size:15px;line-height:1.4;">Dead stock</h2>
        ${deadRows}
        ${emailButtonHtml(`${basePublic}/products`, "Review inventory", brand)}
      `;
    } else {
      // For other kinds we no longer send scheduled mails
      return new Response(JSON.stringify({ error: 'scheduled report kind not supported' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const footer = `<tr><td style="padding:16px 28px;border-top:1px solid #e9e3f3;color:#777183;font-size:12px;line-height:1.5;">Inventory alert for ${escapeHtml(businessName)} · Stallo</td></tr>`;

    const html = emailShell({ preheader: subject, headerHtml: emailHeaderHtml(businessName, "Inventory report", brand), bodyHtml: htmlBody, brandColor: brand, footerHtml: footer });

    // Send from Stallo global sender
    const fallbackFrom = Deno.env.get("TENANT_FALLBACK_FROM_EMAIL") || Deno.env.get("IGNITEKRAFT_FROM_EMAIL") || "noreply@tapkobo.ignitekraft.com";
    const fallbackName = Deno.env.get("IGNITEKRAFT_FROM_NAME") || "Stallo";
    const fromAddr = fmtFrom(fallbackName, fallbackFrom);

    // If in debug mode, return sample rows and logo fetch status without sending emails
    if (debugMode) {
      // sample low stock rows (explicit query flow) and explicit counts
      let sampleLow: any[] = [];
      let productCount = 0;
      let lowCountExplicit = 0;
      let deadCountExplicit = 0;
      // additional diagnostics: unfiltered low rows and matching product org counts
      let lowListCount = 0;
      let lowPidsCount = 0;
      let lowPidsMatchingOrg = 0;
      try {
        const prodsRes = await supabase.from('products').select('id').eq('organization_id', body.organizationId);
        const pids = (prodsRes.data || []).map((p: any) => p.id).filter(Boolean);
        productCount = pids.length;
        const productSet = new Set(pids);
        if (pids.length) {
          const lowAll = await supabase.from('low_stock_alerts').select('product_id,sku,name,branch_name,current_stock,reorder_point').limit(500);
          const lowMatched = (lowAll.data || []).filter((r: any) => productSet.has(r.product_id));
          sampleLow = lowMatched.slice(0, 10);
          lowCountExplicit = lowMatched.length;
        }

        try {
          const pvAll = await supabase.from('product_velocity').select('product_id,name,total_stock,days_since_movement').limit(200);
          deadCountExplicit = (pvAll.data || []).filter((r: any) => productSet.has(r.product_id) && (r.days_since_movement === null || Number(r.days_since_movement) >= 30)).length;
        } catch (e) {
          deadCountExplicit = 0;
        }

        try {
          const lowAll = await supabase.from('low_stock_alerts').select('product_id,sku,name,branch_name,current_stock,reorder_point').limit(500);
          const lowAllData = lowAll.data || [];
          lowListCount = lowAllData.length;
          const lowPids = [...new Set(lowAllData.map((r: any) => r.product_id).filter(Boolean))];
          lowPidsCount = lowPids.length;
          const matching = lowPids.filter((pid) => productSet.has(pid)).length;
          lowPidsMatchingOrg = matching;
        } catch (e) {
          lowListCount = 0;
          lowPidsCount = 0;
          lowPidsMatchingOrg = 0;
        }
      } catch (_e) {
        sampleLow = [];
      }

      return new Response(JSON.stringify({
        ok: true,
        debug: true,
        counts: { low: lowCount, dead: (deadList || []).length },
        explicitCounts: { productCount, lowCountExplicit, deadCountExplicit },
        lowDiagnostics: { lowListCount, lowPidsCount, lowPidsMatchingOrg },
        sampleLow: sampleLow.slice(0, 10),
        sampleDead: (deadList || []).slice(0, 10),
        logo: { platformLogoUrl, logoFetchOk, logoFetchUsedDataUri, logoDataUriPreview },
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const results: any[] = [];
    for (const to of recipients) {
      try {
        const r = await sendEmail({ from: fromAddr, to, subject, html, tags: [{ name: 'kind', value: body.kind }] });
        results.push({ to, ok: true, id: r.id });
      } catch (e) {
        results.push({ to, ok: false, error: (e as Error).message });
      }
    }

    // Insert a log row for this scheduled send with resolved counts
    try {
      await supabase.from('email_log').insert({
        organization_id: body.organizationId,
        kind: 'inventory-scheduled',
        recipient: recipients.join(','),
        subject,
        status: 'sent',
        provider_id: `scheduled|${new Date().toISOString()}`,
        metadata: JSON.stringify({ counts: { low: lowCount, dead: (deadList || []).length } }),
      });
    } catch (_e) {
      // ignore logging errors
    }

    // return counts for diagnostics
    return new Response(JSON.stringify({ ok: true, results, counts: { low: lowCount, dead: (deadList || []).length } }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
