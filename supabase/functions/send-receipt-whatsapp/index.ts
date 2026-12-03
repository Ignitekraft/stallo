import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface Body {
  organizationId: string;
  orderId: string;
  recipientPhone?: string;
  receiptUrl?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  try {
    const body = (await req.json()) as Body;
    if (!body?.organizationId || !body?.orderId) {
      return new Response(JSON.stringify({ error: "missing fields" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      console.error("Missing Supabase environment variables");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userResult, error: authError } = await userClient.auth.getUser();
    if (authError || !userResult.user) {
      return new Response(JSON.stringify({ error: "unauthenticated" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      supabaseUrl,
      serviceRoleKey,
    );

    const { data: membership, error: membershipError } = await supabase
      .from("organization_members")
      .select("id")
      .eq("organization_id", body.organizationId)
      .eq("user_id", userResult.user.id)
      .maybeSingle();
    if (membershipError) throw membershipError;
    if (!membership) {
      return new Response(JSON.stringify({ error: "forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, organization_id, total_amount, customer:customers(name, phone, phone_whatsapp)")
      .eq("id", body.orderId)
      .eq("organization_id", body.organizationId)
      .maybeSingle();
    if (orderError) throw orderError;
    if (!order) {
      return new Response(JSON.stringify({ error: "Order not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const customer = Array.isArray(order.customer) ? order.customer[0] : order.customer;
    const recipientPhone = customer?.phone_whatsapp || customer?.phone;
    if (!recipientPhone || (body.recipientPhone && body.recipientPhone !== recipientPhone)) {
      return new Response(JSON.stringify({ error: "Order customer phone does not match" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: settings } = await supabase
      .from("organization_settings")
      .select("business_name,whatsapp_api_key,whatsapp_business_phone_id,whatsapp_verified,whatsapp_receipt_template")
      .eq("organization_id", body.organizationId)
      .maybeSingle();

    if (!settings?.whatsapp_api_key || !settings?.whatsapp_business_phone_id || !settings?.whatsapp_verified) {
      return new Response(JSON.stringify({ error: "WhatsApp not configured" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate and format phone number (remove non-digits)
    const phone = String(recipientPhone).replace(/[^\d+]/g, "");
    if (!/^\d{10,}$/.test(phone.replace(/^\+/, ""))) {
      return new Response(JSON.stringify({ error: "invalid phone number" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Build message
    const cur = "NGN";
    const totalStr = new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency: cur,
      maximumFractionDigits: 2,
    }).format(Number(order.total_amount) || 0).replace(/NGN\s/, "");

    const template = settings.whatsapp_receipt_template || 
      `Hi {{customer}}, thanks for shopping at {{business}}. Your receipt for {{total}} is ready: {{url}}`;
    
    const message = template
      .replace("{{customer}}", customer?.name || "valued customer")
      .replace("{{business}}", settings.business_name || "our store")
      .replace("{{total}}", totalStr)
      .replace("{{url}}", body.receiptUrl || "");

    // Send via WhatsApp Business API
    const waRes = await fetch(
      `https://graph.instagram.com/v18.0/${settings.whatsapp_business_phone_id}/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${settings.whatsapp_api_key}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: phone,
          type: "text",
          text: { body: message },
        }),
      },
    );

    let messageId = "";
    let errMsg: string | null = null;

    if (!waRes.ok) {
      const errData = await waRes.json().catch(() => ({})) as any;
      errMsg = errData?.error?.message || `WhatsApp API error ${waRes.status}`;
    } else {
      const waData = await waRes.json() as any;
      messageId = waData?.messages?.[0]?.id || "";
      if (!messageId) errMsg = "No message ID returned";
    }

    // Log to database
    await supabase.from("whatsapp_receipts_log").insert({
      organization_id: body.organizationId,
      order_id: body.orderId,
      customer_phone: phone,
      status: errMsg ? "failed" : "sent",
      error_message: errMsg,
      sent_at: errMsg ? null : new Date().toISOString(),
    }).catch(() => null); // Don't fail if log insert fails

    if (errMsg) {
      return new Response(JSON.stringify({ error: errMsg }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, messageId }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
