import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders } from "../_shared/email.ts";

interface VerifyRequest {
  organizationId: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  try {
    const body = (await req.json()) as VerifyRequest;

    if (!body?.organizationId) {
      return new Response(JSON.stringify({ error: "organizationId required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }


    // Allow either a global backend key or a tenant-provided key. We'll fetch
    // the org settings (service role) and prefer verifying the tenant key if
    // present, otherwise fall back to the global RESEND_API_KEY env var.

    // Verify organization has sender email configured
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: settings, error } = await supabase
      .from("organization_settings")
      .select("sender_email, sender_name, email, resend_api_key, resend_api_key_verified")
      .eq("organization_id", body.organizationId)
      .maybeSingle();

    if (error) {
      return new Response(
        JSON.stringify({ success: false, error: "Failed to verify settings" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Allow fallback to the generic organization email if sender_email (verified sender)
    // is not set. Many orgs only populate `email` in their profile during setup.
    if (!settings?.sender_email && !settings?.email) {
      return new Response(
        JSON.stringify({
          success: false,
          verified: false,
          error: "Sender email not configured. Please set up your sender email in settings.",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const globalKey = Deno.env.get("RESEND_API_KEY");
    const tenantKey = (settings as any)?.resend_api_key as string | null | undefined;

    if (!globalKey && !tenantKey) {
      return new Response(
        JSON.stringify({
          success: false,
          verified: false,
          error: "Backend email service not configured. Please contact support.",
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // If tenant provided a key, verify it by making a harmless GET to domains.
    // If verification succeeds mark `resend_api_key_verified` accordingly.
    const RESEND_API_URL = "https://api.resend.com";
    let verified = false;
    if (tenantKey) {
      try {
        const resp = await fetch(`${RESEND_API_URL}/domains`, {
          method: "GET",
          headers: { Authorization: `Bearer ${tenantKey}` },
        });
        verified = resp.ok;
        await supabase
          .from("organization_settings")
          .update({ resend_api_key_verified: verified })
          .eq("organization_id", body.organizationId);
      } catch (err) {
        verified = false;
        await supabase
          .from("organization_settings")
          .update({ resend_api_key_verified: false })
          .eq("organization_id", body.organizationId);
      }
    } else if (globalKey) {
      // If only global key exists we consider the system ready; tenants without
      // their own key are implicitly verified by the backend configuration.
      verified = true;
    }

    return new Response(
      JSON.stringify({ success: true, verified, message: "Email service ready" }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("Email verification error:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Verification failed" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
