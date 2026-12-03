import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const { apiKey, phoneNumberId } = await req.json();

    if (!apiKey || !phoneNumberId) {
      return new Response(
        JSON.stringify({ error: "API key and phone number ID required" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    // Test WhatsApp API by fetching phone number info
    const testRes = await fetch(
      `https://graph.instagram.com/v18.0/${phoneNumberId}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      }
    );

    if (testRes.ok) {
      const data = await testRes.json();
      return new Response(
        JSON.stringify({
          success: true,
          verified: true,
          phoneNumber: data.display_phone_number,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (testRes.status === 400 || testRes.status === 401) {
      const errorData = await testRes.json();
      return new Response(
        JSON.stringify({
          success: false,
          error: errorData.error?.message || "Invalid credentials",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ success: false, error: "Verification failed" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("Verify WhatsApp error:", error);
    return new Response(
      JSON.stringify({ error: error.message || "Verification failed" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
