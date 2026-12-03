import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface ReconciliationRequest {
  action: "list" | "orders" | "resolve";
  organization_id?: string;
  unmatched_transaction_id?: string;
  order_id?: string;
  reason?: string;
  amount?: string;
  currency?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const input = await req.json() as ReconciliationRequest;
    if (!["list", "orders", "resolve"].includes(input.action)) {
      return json({ error: "invalid_request" }, 400);
    }
    const authorization = req.headers.get("Authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) {
      return json({ error: "unauthenticated" }, 401);
    }
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceKey) {
      throw new Error("Missing Supabase server configuration");
    }
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: userResult, error: authError } = await userClient.auth.getUser();
    if (authError || !userResult.user) return json({ error: "unauthenticated" }, 401);
    const client = createClient(supabaseUrl, serviceKey);
    const { data: isPlatformAdmin, error: adminError } = await client.rpc(
      "is_platform_admin",
      { _user_id: userResult.user.id },
    );
    if (adminError) throw adminError;
    const platformAdmin = isPlatformAdmin === true;

    if (input.action === "list") {
      const orgId = input.organization_id;
      const scopedOrgId = orgId && isUuid(orgId) ? orgId : null;
      if (!scopedOrgId && !platformAdmin) return json({ error: "forbidden" }, 403);
      if (scopedOrgId && !platformAdmin) {
        const hasAccess = await hasFinancialAccess(client, userResult.user.id, scopedOrgId, "view");
        if (!hasAccess) return json({ error: "forbidden" }, 403);
      }

      let rowsQuery = client
        .from("unmatched_provider_transactions")
        .select("id, organization_id, provider, merchant_account_id, provider_transaction_id, provider_reference, payment_method, provider_status, amount, currency, match_reason, event_data, created_at")
        .is("resolved_at", null)
        .order("created_at", { ascending: false })
        .limit(100);
      if (scopedOrgId) {
        rowsQuery = platformAdmin
          ? rowsQuery.or(`organization_id.eq.${scopedOrgId},organization_id.is.null`)
          : rowsQuery.eq("organization_id", scopedOrgId);
      }
      const { data: rows, error: rowsError } = await rowsQuery;
      if (rowsError) throw rowsError;
      let organizations: { id: string; name: string }[] = [];
      if (platformAdmin) {
        const { data, error } = await client.from("organizations").select("id, name").order("name");
        if (error) throw error;
        organizations = data ?? [];
      }
      return json({ transactions: rows ?? [], organizations, is_platform_admin: platformAdmin });
    }

    if (!isUuid(input.organization_id)) return json({ error: "invalid_request" }, 400);
    if (!platformAdmin) {
      const action = input.action === "resolve" ? "approve" : "view";
      const hasAccess = await hasFinancialAccess(client, userResult.user.id, input.organization_id, action);
      if (!hasAccess) return json({ error: "forbidden" }, 403);
    }

    if (input.action === "orders") {
      if (!isMoney(input.amount) || !isCurrency(input.currency)) {
        return json({ error: "invalid_request" }, 400);
      }
      const { data: organizationSettings, error: settingsError } = await client
        .from("organization_settings")
        .select("currency")
        .eq("organization_id", input.organization_id)
        .maybeSingle();
      if (settingsError) throw settingsError;
      if (organizationSettings?.currency !== input.currency) {
        return json({ orders: [] });
      }
      const { data: orders, error: ordersError } = await client
        .from("orders")
        .select("id, branch_name, total_amount, created_at")
        .eq("organization_id", input.organization_id)
        .eq("status", "PENDING")
        .eq("is_parked", false)
        .eq("total_amount", input.amount)
        .order("created_at", { ascending: false })
        .limit(100);
      if (ordersError) throw ordersError;
      return json({ orders: orders ?? [] });
    }

    if (
      !isUuid(input.unmatched_transaction_id) ||
      !isUuid(input.order_id) ||
      typeof input.reason !== "string" ||
      input.reason.trim().length < 10
    ) {
      return json({ error: "invalid_request" }, 400);
    }
    const { data: transaction, error: resolveError } = await client.rpc(
      "resolve_unmatched_provider_transaction",
      {
        _unmatched_transaction_id: input.unmatched_transaction_id,
        _organization_id: input.organization_id,
        _order_id: input.order_id,
        _actor_id: userResult.user.id,
        _reason: input.reason.trim(),
      },
    );
    if (resolveError) throw resolveError;
    return json({ resolved: true, payment_transaction_id: transaction });
  } catch (error) {
    console.error("Payment reconciliation request failed:", error);
    return json({ error: error instanceof Error ? error.message : "payment_reconciliation_failed" }, 500);
  }
});

async function hasFinancialAccess(
  client: ReturnType<typeof createClient>,
  userId: string,
  organizationId: string,
  action: "view" | "approve",
): Promise<boolean> {
  const { data, error } = await client.rpc("has_org_permission", {
    _user_id: userId,
    _organization_id: organizationId,
    _area: "financials",
    _action: action,
  });
  if (error) throw error;
  return data === true;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

function isMoney(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
