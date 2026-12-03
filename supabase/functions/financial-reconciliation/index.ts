import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  analyzeReconciliation,
  canAccessFinancialOrganization,
  subtractExact,
  sumExact,
} from "../_shared/financial-reconciliation.ts";
import { buildInventoryValuation } from "../_shared/inventory-valuation.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface RequestBody {
  action: "dashboard" | "inventory" | "transactions" | "run" | "resolve" | "adjust" | "save_mapping";
  organization_id?: string;
  transaction_filters?: {
    search?: string;
    provider?: string;
    branch?: string;
    status?: string;
    transaction_type?: string;
    from?: string;
    to?: string;
    offset?: number;
    limit?: number;
  };
  exception_id?: string;
  reason?: string;
  adjustment_id?: string;
  currency?: string;
  entries?: { account_code: string; entry_type: "DEBIT" | "CREDIT"; amount: string; description?: string }[];
  reversal_of?: string;
  account_code?: string;
  accounting_account_id?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const input = await req.json() as RequestBody;
    if (!["dashboard", "inventory", "transactions", "run", "resolve", "adjust", "save_mapping"].includes(input.action)) {
      return json({ error: "invalid_request" }, 400);
    }
    const authorization = req.headers.get("Authorization") ?? "";
    if (!authorization.startsWith("Bearer ")) return json({ error: "unauthenticated" }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !anonKey || !serviceKey) throw new Error("Missing Supabase server configuration");

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: authResult, error: authError } = await userClient.auth.getUser();
    if (authError || !authResult.user) return json({ error: "unauthenticated" }, 401);
    if (!isUuid(input.organization_id)) return json({ error: "invalid_request" }, 400);
    const userId = authResult.user.id;
    const client = createClient(supabaseUrl, serviceKey);
    const { data: isAdmin, error: adminError } = await client.rpc("is_platform_admin", { _user_id: userId });
    if (adminError) throw adminError;
    const permissionAction = ["dashboard", "inventory", "transactions"].includes(input.action) ? "view" : "approve";
    const hasFinancialAccess = isAdmin === true
      || await requireFinancialAccess(client, userId, input.organization_id, permissionAction);
    if (!canAccessFinancialOrganization(input.organization_id, hasFinancialAccess ? input.organization_id : null, isAdmin === true)) {
      return json({ error: "forbidden" }, 403);
    }

    if (input.action === "resolve") {
      if (!isUuid(input.exception_id) || !validReason(input.reason)) return json({ error: "invalid_request" }, 400);
      const { data, error } = await client.from("financial_reconciliation_exceptions")
        .update({
          status: "RESOLVED",
          resolved_at: new Date().toISOString(),
          resolved_by: userId,
          resolution_reason: input.reason.trim(),
        })
        .eq("id", input.exception_id)
        .eq("organization_id", input.organization_id)
        .eq("status", "OPEN")
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: "exception_not_open" }, 409);
      return json({ resolved: true });
    }

    if (input.action === "save_mapping") {
      if (!isText(input.account_code, 1, 64) || !isUuid(input.accounting_account_id)) {
        return json({ error: "invalid_request" }, 400);
      }
      const { error } = await client.from("financial_accounting_mappings").upsert({
        organization_id: input.organization_id,
        account_code: input.account_code.trim(),
        accounting_account_id: input.accounting_account_id,
        created_by: userId,
      }, { onConflict: "organization_id,account_code" });
      if (error) throw error;
      return json({ saved: true });
    }

    if (input.action === "inventory") {
      return json(await loadInventoryValuation(client, input.organization_id));
    }

    if (input.action === "transactions") {
      const validationError = validateTransactionFilters(input.transaction_filters);
      if (validationError) return json({ error: validationError }, 400);
      return json(await loadTransactionPage(client, input.organization_id, input.transaction_filters ?? {}));
    }

    if (input.action === "adjust") {
      if (
        !isUuid(input.adjustment_id) ||
        (input.reversal_of !== undefined && !isUuid(input.reversal_of)) ||
        !isCurrency(input.currency) ||
        !validReason(input.reason) ||
        !Array.isArray(input.entries) ||
        input.entries.length < 2 ||
        input.entries.some((entry) =>
          !isText(entry.account_code, 1, 64) ||
          !["DEBIT", "CREDIT"].includes(entry.entry_type) ||
          !isMoney(entry.amount) ||
          (entry.description !== undefined && !isText(entry.description, 1, 200))
        )
      ) return json({ error: "invalid_request" }, 400);
      const { data: ledgerId, error } = await client.rpc("post_financial_reconciliation_adjustment", {
        _request_id: input.adjustment_id,
        _organization_id: input.organization_id,
        _currency: input.currency,
        _reason: input.reason.trim(),
        _entries: input.entries,
        _actor_id: userId,
        _exception_id: input.exception_id ?? null,
        _reversal_of: input.reversal_of ?? null,
      });
      if (error) throw error;
      return json({ posted: true, financial_ledger_transaction_id: ledgerId });
    }

    if (input.action === "run") {
      const { data: run, error: runError } = await client.from("financial_reconciliation_runs")
        .insert({ organization_id: input.organization_id, provider: "ALL", status: "RUNNING", started_by: userId })
        .select("id")
        .single();
      if (runError) throw runError;
      try {
        const data = await loadRecords(client, input.organization_id);
        const findings = analyzeReconciliation(data);
        for (const item of findings) {
          const { data: existing, error: existingError } = await client
            .from("financial_reconciliation_exceptions")
            .select("id, occurrence_count")
            .eq("organization_id", input.organization_id)
            .eq("fingerprint", item.fingerprint)
            .eq("status", "OPEN")
            .maybeSingle();
          if (existingError) throw existingError;
          const now = new Date().toISOString();
          if (existing) {
            const { error } = await client.from("financial_reconciliation_exceptions")
              .update({
                provider: item.provider,
                severity: item.severity,
                summary: item.summary,
                source_type: item.source_type,
                source_id: item.source_id,
                evidence: item.evidence,
                last_seen_at: now,
                occurrence_count: existing.occurrence_count + 1,
                last_run_id: run.id,
              })
              .eq("id", existing.id)
              .eq("status", "OPEN");
            if (error) throw error;
          } else {
            const { error } = await client.from("financial_reconciliation_exceptions").insert({
              organization_id: input.organization_id,
              provider: item.provider,
              exception_type: item.exception_type,
              severity: item.severity,
              fingerprint: item.fingerprint,
              summary: item.summary,
              source_type: item.source_type,
              source_id: item.source_id,
              evidence: item.evidence,
              last_run_id: run.id,
            });
            if (error?.code === "23505") {
              const { error: retryError } = await client.from("financial_reconciliation_exceptions")
                .update({
                  last_seen_at: now,
                  occurrence_count: 2,
                  last_run_id: run.id,
                  evidence: item.evidence,
                  summary: item.summary,
                  severity: item.severity,
                })
                .eq("organization_id", input.organization_id)
                .eq("fingerprint", item.fingerprint)
                .eq("status", "OPEN");
              if (retryError) throw retryError;
            } else if (error) throw error;
          }
        }

        const activeFingerprints = findings.map((item) => item.fingerprint);
        let staleQuery = client.from("financial_reconciliation_exceptions")
          .update({
            status: "RESOLVED",
            resolved_at: new Date().toISOString(),
            resolved_by: userId,
            resolution_reason: "No longer detected by the latest reconciliation run.",
          })
          .eq("organization_id", input.organization_id)
          .eq("status", "OPEN");
        if (activeFingerprints.length) {
          staleQuery = staleQuery.not("fingerprint", "in", `(${activeFingerprints.map((item) => `"${item.replaceAll('"', '""')}"`).join(",")})`);
        }
        const { error: staleError } = await staleQuery;
        if (staleError) throw staleError;

        const { error: updateRunError } = await client.from("financial_reconciliation_runs")
          .update({
            status: "COMPLETED",
            completed_at: new Date().toISOString(),
            records_examined: countExamined(data),
            records_matched: Math.max(0, countExamined(data) - new Set(findings
              .map((item) => `${item.source_type ?? ""}:${item.source_id ?? ""}`)).size),
            exceptions_found: findings.length,
          })
          .eq("id", run.id);
        if (updateRunError) throw updateRunError;
        return json({ run_id: run.id, findings: findings.length });
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 500) : "Reconciliation failed";
        const { error: updateError } = await client.from("financial_reconciliation_runs")
          .update({ status: "FAILED", completed_at: new Date().toISOString(), failure_message: message })
          .eq("id", run.id);
        if (updateError) console.error("Could not mark reconciliation run failed:", updateError);
        throw error;
      }
    }

    const data = await loadRecords(client, input.organization_id);
    const [
      exceptionResult,
      exceptionCountResult,
      runsResult,
      accountResult,
      mappingsResult,
      adjustmentResult,
    ] = await Promise.all([
      client.from("financial_reconciliation_exceptions")
        .select("id, provider, exception_type, severity, summary, source_type, source_id, evidence, status, first_seen_at, last_seen_at, occurrence_count, resolution_reason")
        .eq("organization_id", input.organization_id)
        .order("last_seen_at", { ascending: false })
        .limit(500),
      client.from("financial_reconciliation_exceptions")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", input.organization_id)
        .eq("status", "OPEN"),
      client.from("financial_reconciliation_runs")
        .select("id, provider, status, records_examined, records_matched, exceptions_found, failure_message, started_at, completed_at")
        .eq("organization_id", input.organization_id)
        .order("started_at", { ascending: false })
        .limit(20),
      client.from("accounting_accounts")
        .select("id, code, name, account_type, system_key")
        .eq("organization_id", input.organization_id)
        .eq("is_active", true)
        .order("code"),
      client.from("financial_accounting_mappings")
        .select("account_code, accounting_account_id")
        .eq("organization_id", input.organization_id),
      client.from("financial_reconciliation_adjustments")
        .select("id, currency, reason, financial_ledger_transaction_id, accounting_journal_id, exception_id, reversal_of, actor_id, created_at")
        .eq("organization_id", input.organization_id)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);
    const error = exceptionResult.error || exceptionCountResult.error || runsResult.error || accountResult.error ||
      mappingsResult.error || adjustmentResult.error;
    if (error) throw error;
    const settlements = data.settlements;
    const settledItems = data.settlementItems.filter((item) =>
      settlements.some((settlement) => settlement.id === item.settlement_record_id && settlement.status === "SETTLED"));
    const pendingItems = data.settlementItems.filter((item) =>
      settlements.some((settlement) =>
        settlement.id === item.settlement_record_id && ["REPORTED", "PROCESSING"].includes(String(settlement.status))));
    const settlementTransactionIds = (items: typeof data.settlementItems) => new Set(items.flatMap((item) => {
      if (item.payment_transaction_id) return [String(item.payment_transaction_id)];
      const settlement = settlements.find((row) => row.id === item.settlement_record_id);
      const transaction = data.transactions.find((row) =>
        row.provider === settlement?.provider &&
        row.provider_transaction_id === item.provider_transaction_id);
      return transaction ? [String(transaction.id)] : [];
    }));
    const settledTxnIds = settlementTransactionIds(settledItems);
    const settlementRecordedTxnIds = settlementTransactionIds(data.settlementItems);
    const pendingTxns = data.transactions.filter((transaction) =>
      !settlementRecordedTxnIds.has(String(transaction.id)));
    const digitalSales = data.transactions.map((transaction) => transaction.gross_amount);
    const operationalSales = data.orders
      .filter((order) => ["PAID", "DEBT"].includes(String(order.status)))
      .map((order) => order.total_amount);
    const cashSales = data.orders
      .filter((order) => order.status === "PAID" && String(order.payment_method).toUpperCase() === "CASH")
      .map((order) => order.total_amount);
    const latestPendingByOrder = new Map<string, typeof data.intents[number]>();
    for (const intent of data.intents) {
      if (!["CREATED", "REQUIRES_ACTION", "PROCESSING"].includes(String(intent.status))) continue;
      const orderId = String(intent.order_id);
      const current = latestPendingByOrder.get(orderId);
      if (!current || String(intent.created_at) > String(current.created_at)) {
        latestPendingByOrder.set(orderId, intent);
      }
    }
    const paymentBreakdown = new Map<string, { provider: string; payment_method: string; currency: string; amount: string[]; count: number }>();
    for (const transaction of data.transactions) {
      const provider = String(transaction.provider);
      const method = String(transaction.payment_method);
      const paymentCurrency = String(transaction.currency);
      const key = `${provider}:${method}:${paymentCurrency}`;
      const current = paymentBreakdown.get(key) ?? {
        provider,
        payment_method: method,
        currency: paymentCurrency,
        amount: [],
        count: 0,
      };
      current.amount.push(String(transaction.gross_amount));
      current.count++;
      paymentBreakdown.set(key, current);
    }
    const recentTransactions = [...data.transactions]
      .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
      .slice(0, 100)
      .map((transaction) => {
        const item = data.settlementItems.find((settlementItem) => {
          if (settlementItem.payment_transaction_id === transaction.id) return true;
          if (settlementItem.provider_transaction_id !== transaction.provider_transaction_id) return false;
          return settlements.some((settlement) =>
            settlement.id === settlementItem.settlement_record_id &&
            settlement.provider === transaction.provider);
        });
        const settlement = item
          ? settlements.find((row) => row.id === item.settlement_record_id)
          : null;
        const fee = data.fees.find((row) => row.payment_transaction_id === transaction.id);
        const order = data.orders.find((row) => row.id === transaction.order_id);
        return {
          id: transaction.id,
          transaction_type: "PAYMENT",
          provider: transaction.provider,
          provider_transaction_id: transaction.provider_transaction_id,
          provider_reference: transaction.provider_reference,
          payment_method: transaction.payment_method,
          amount: transaction.gross_amount,
          currency: transaction.currency,
          created_at: transaction.created_at,
          verified_at: transaction.verified_at,
          provider_status: transaction.provider_status,
          order_id: transaction.order_id,
          order_reference: order?.reference_id ?? null,
          branch_name: order?.branch_name ?? null,
          settlement_status: settlement?.status ?? "NOT_REPORTED",
          settlement_reference: settlement?.provider_settlement_id ?? null,
          settled_net_amount: settlement?.status === "SETTLED" ? item?.net_amount ?? null : null,
          provider_fee: item?.provider_fees ?? fee?.provider_processing_fee ?? null,
          tapkobo_fee: fee?.fee_amount ?? null,
          tapkobo_fee_status: fee?.status ?? null,
          fee_collection_method: fee?.collection_method ?? null,
          fee_provider_settlement_reference: fee?.provider_settlement_reference ?? null,
          reconciliation_status: exceptionResult.data?.some((exception) =>
            exception.status === "OPEN" && exception.source_id === transaction.id)
            ? "OPEN_EXCEPTION"
            : "NO_OPEN_EXCEPTION_RECORDED",
          event_timeline: [
            {
              event: "Payment independently verified",
              status: transaction.provider_status,
              occurred_at: transaction.verified_at,
              source: transaction.provider,
              reference: transaction.provider_reference ?? transaction.provider_transaction_id,
            },
            ...data.events.filter((event) => event.related_transaction_id === transaction.id)
              .map((event) => ({
                event: event.event_type,
                status: event.processing_status,
                occurred_at: event.processed_at ?? event.received_at,
                source: event.provider,
                reference: event.provider_event_id,
              })),
            ...(settlement ? [{
              event: "Provider settlement record",
              status: settlement.status,
              occurred_at: settlement.settled_at ?? settlement.reported_at,
              source: settlement.provider,
              reference: settlement.provider_settlement_id,
            }] : []),
            ...(fee ? [{
              event: "Stallo fee lifecycle",
              status: fee.status,
              occurred_at: fee.created_at,
              source: fee.collection_method ?? "Stallo fee record",
              reference: fee.provider_settlement_reference,
            }] : []),
          ].sort((left, right) => String(left.occurred_at).localeCompare(String(right.occurred_at))),
        };
      });
    const branchNames = new Map(data.branches.map((branch) => [String(branch.id), String(branch.name)]));
    const recentSettlements = [...settlements]
      .sort((left, right) => String(right.reported_at).localeCompare(String(left.reported_at)))
      .map((settlement) => ({
        id: settlement.id,
        branch_name: settlement.branch_id ? branchNames.get(String(settlement.branch_id)) ?? "Branch unavailable" : "Unassigned",
        provider: settlement.provider,
        provider_settlement_id: settlement.provider_settlement_id,
        currency: settlement.currency,
        gross_amount: settlement.gross_amount,
        provider_fees: settlement.provider_fees,
        platform_fees: settlement.platform_fees,
        net_amount: settlement.net_amount,
        status: settlement.status,
        settled_at: settlement.settled_at,
        reported_at: settlement.reported_at,
      }));
    const walletByCurrency = new Map<string, {
      received: string[];
      pendingPayments: string[];
      pendingSettlement: string[];
      merchantProceeds: string[];
      feesDue: string[];
      feesCollected: string[];
      feesFailed: string[];
      feesReversed: string[];
      refundsAndReversals: string[];
    }>();
    const walletTotals = (currency: string) => {
      const totals = walletByCurrency.get(currency) ?? {
        received: [],
        pendingPayments: [],
        pendingSettlement: [],
        merchantProceeds: [],
        feesDue: [],
        feesCollected: [],
        feesFailed: [],
        feesReversed: [],
        refundsAndReversals: [],
      };
      walletByCurrency.set(currency, totals);
      return totals;
    };
    for (const transaction of data.transactions) {
      walletTotals(String(transaction.currency)).received.push(String(transaction.gross_amount));
    }
    for (const intent of latestPendingByOrder.values()) {
      walletTotals(String(intent.currency)).pendingPayments.push(String(intent.expected_amount));
    }
    for (const transaction of pendingTxns) {
      walletTotals(String(transaction.currency)).pendingSettlement.push(String(transaction.gross_amount));
    }
    for (const item of pendingItems) {
      const settlement = settlements.find((row) => row.id === item.settlement_record_id);
      if (settlement) walletTotals(String(settlement.currency)).pendingSettlement.push(String(item.net_amount));
    }
    for (const item of settledItems) {
      const settlement = settlements.find((row) => row.id === item.settlement_record_id);
      if (settlement) walletTotals(String(settlement.currency)).merchantProceeds.push(String(item.net_amount));
    }
    for (const settlement of settlements) {
      if (settlement.status === "REVERSED") {
        walletTotals(String(settlement.currency)).refundsAndReversals.push(String(settlement.net_amount));
      }
    }
    for (const fee of data.fees) {
      const totals = walletTotals(String(fee.currency));
      const amountDue = subtractExact(fee.fee_amount, fee.collected_amount);
      if (fee.status === "REVERSED") {
        totals.feesReversed.push(String(fee.collected_amount));
        totals.refundsAndReversals.push(String(fee.collected_amount));
      } else if (fee.status === "FAILED") {
        totals.feesFailed.push(amountDue);
      } else if (fee.status !== "COLLECTED") {
        totals.feesDue.push(amountDue);
      }
      if (fee.status !== "REVERSED") totals.feesCollected.push(String(fee.collected_amount));
    }

    return json({
      metrics: {
        operational_sales: sumExact(operationalSales),
        cash_recorded: sumExact(cashSales),
        digitally_verified: sumExact(digitalSales),
        pending_payments: sumExact([...latestPendingByOrder.values()].map((intent) => intent.expected_amount)),
        pending_settlements: sumExact([
          ...pendingTxns.map((transaction) => transaction.gross_amount),
          ...pendingItems.map((item) => item.net_amount),
        ]),
        merchant_proceeds: sumExact(settledItems.map((item) => item.net_amount)),
        provider_processing_fees: sumExact(settledItems.map((item) => item.provider_fees)),
        tapkobo_fees_due: sumExact(data.fees
          .filter((fee) => ["CALCULATED", "PENDING", "FAILED", "ADJUSTED"].includes(String(fee.status)))
          .map((fee) => subtractExact(fee.fee_amount, fee.collected_amount))),
        tapkobo_fees_collected: sumExact(data.fees
          .filter((fee) => fee.status !== "REVERSED")
          .map((fee) => fee.collected_amount)),
        unmatched_transactions: data.unmatched.filter((row) => !row.resolved_at).length,
        refunds_and_reversals: sumExact([
          ...settlements.filter((settlement) => settlement.status === "REVERSED").map((row) => row.net_amount),
          ...data.fees.filter((fee) => fee.status === "REVERSED").map((row) => row.collected_amount),
        ]),
        open_exceptions: exceptionCountResult.count ?? 0,
        provider_balance: null,
        provider_balance_source: null,
        provider_balance_as_of: null,
        settlement_source: settlements.length ? "Provider-reported settlement records stored in Stallo" : null,
        settlement_as_of: settlements.reduce<string | null>((latest, row) => {
          const value = String(row.settled_at ?? row.reported_at ?? "");
          return value && (!latest || value > latest) ? value : latest;
        }, null),
        internal_as_of: new Date().toISOString(),
      },
      wallet_by_currency: [...walletByCurrency.entries()].map(([currency, totals]) => ({
        currency,
        total_received: sumExact(totals.received),
        pending_payments: sumExact(totals.pendingPayments),
        pending_settlement: sumExact(totals.pendingSettlement),
        confirmed_merchant_proceeds: sumExact(totals.merchantProceeds),
        tapkobo_fees_due: sumExact(totals.feesDue),
        tapkobo_fees_collected: sumExact(totals.feesCollected),
        tapkobo_fees_failed: sumExact(totals.feesFailed),
        tapkobo_fees_reversed: sumExact(totals.feesReversed),
        refunds_and_reversals: sumExact(totals.refundsAndReversals),
      })),
      exceptions: exceptionResult.data ?? [],
      runs: runsResult.data ?? [],
      payment_breakdown: [...paymentBreakdown.values()].map((item) => ({
        provider: item.provider,
        payment_method: item.payment_method,
        currency: item.currency,
        amount: sumExact(item.amount),
        count: item.count,
      })),
      recent_transactions: recentTransactions,
      recent_settlements: recentSettlements,
      accounts: accountResult.data ?? [],
      mappings: mappingsResult.data ?? [],
      adjustments: adjustmentResult.data ?? [],
      data_window: "Organization-scoped records are paginated; each source has a 100,000-record safety limit.",
    });
  } catch (error) {
    console.error("Financial reconciliation request failed:", error);
    return json({ error: error instanceof Error ? error.message : "financial_reconciliation_failed" }, 500);
  }
});

async function loadRecords(client: ReturnType<typeof createClient>, organizationId: string) {
  const [orders, intents, transactions, events, settlements, settlementItems, fees, unmatched,
    journals, ledgerTransactions, accountMappings, branches, manualTransfers, manualTerminals] = await Promise.all([
    fetchAll((from, to) => client.from("orders").select("id, status, payment_method, total_amount, created_at, reference_id, branch_name")
      .eq("organization_id", organizationId).order("created_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("payment_intents").select("id, order_id, provider, payment_method, currency, expected_amount, status, expires_at, created_at")
      .eq("organization_id", organizationId).order("created_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("payment_transactions").select("id, payment_intent_id, order_id, provider, provider_transaction_id, provider_reference, payment_method, currency, gross_amount, provider_status, verified_at, created_at")
      .eq("organization_id", organizationId).order("created_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("provider_events").select("id, provider, provider_event_id, event_type, related_transaction_id, processing_status, received_at, processed_at, delivery_count")
      .eq("organization_id", organizationId).order("received_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("settlement_records").select("id, branch_id, provider, provider_settlement_id, currency, gross_amount, provider_fees, platform_fees, net_amount, status, settled_at, reported_at")
      .eq("organization_id", organizationId).order("reported_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("settlement_record_items").select("id, settlement_record_id, payment_transaction_id, provider_transaction_id, gross_amount, provider_fees, platform_fees, net_amount")
      .eq("organization_id", organizationId).order("id").range(from, to)),
    fetchAll((from, to) => client.from("platform_fee_transactions").select("id, provider, fee_amount, collected_amount, provider_processing_fee, status, payment_transaction_id, currency, collection_method, provider_settlement_reference, created_at")
      .eq("organization_id", organizationId).order("created_at").order("id").range(from, to)),
    fetchAll((from, to) => client.from("unmatched_provider_transactions").select("id, provider, provider_transaction_id, amount, currency, match_reason, resolved_at")
      .eq("organization_id", organizationId).order("id").range(from, to)),
    fetchAll((from, to) => client.from("accounting_journals").select("id, source_type, source_id, status")
      .eq("organization_id", organizationId).order("id").range(from, to)),
    fetchAll((from, to) => client.from("financial_ledger_transactions").select("id, currency, source_type, source_id")
      .eq("organization_id", organizationId).order("id").range(from, to)),
    fetchAll((from, to) => client.from("financial_accounting_mappings").select("account_code")
      .eq("organization_id", organizationId).order("account_code").range(from, to)),
    fetchAll((from, to) => client.from("branches").select("id, name")
      .eq("organization_id", organizationId).order("name").range(from, to)),
    fetchAll((from, to) => client.from("manual_bank_transfer_confirmations").select("order_id")
      .eq("organization_id", organizationId).order("order_id").range(from, to)),
    fetchAll((from, to) => client.from("manual_pos_payment_confirmations").select("order_id")
      .eq("organization_id", organizationId).order("order_id").range(from, to)),
  ]);
  const [journalLines, ledgerEntries] = await Promise.all([
    fetchAll((from, to) => client.from("accounting_journal_lines")
      .select("journal_id, debit, credit")
      .eq("organization_id", organizationId)
      .order("id")
      .range(from, to)),
    fetchAll((from, to) => client.from("financial_ledger_entries")
      .select("transaction_id, entry_type, amount, account_code")
      .eq("organization_id", organizationId)
      .order("id")
      .range(from, to)),
  ]);
  return {
    orders,
    intents,
    transactions,
    events,
    settlements,
    settlementItems,
    fees,
    unmatched,
    journals,
    journalLines,
    ledgerTransactions,
    ledgerEntries,
    manualPaymentOrderIds: [...manualTransfers, ...manualTerminals].map((confirmation) => String(confirmation.order_id)),
    branches,
    accountMappings: accountMappings.map((mapping) => String(mapping.account_code)),
  };
}

  async function loadInventoryValuation(client: ReturnType<typeof createClient>, organizationId: string) {
  const [inventory, products] = await Promise.all([
    fetchAll((from, to) => client.from("inventory")
      .select("id, product_id, branch_name, current_stock, reorder_point, updated_at")
      .eq("organization_id", organizationId)
      .order("branch_name")
      .order("id")
      .range(from, to)),
    fetchAll((from, to) => client.from("products")
      .select("id, sku, name, category, currency, cost_price")
      .eq("organization_id", organizationId)
      .order("id")
      .range(from, to)),
  ]);
  return buildInventoryValuation(inventory, products, new Date().toISOString());
}

async function loadTransactionPage(
  client: ReturnType<typeof createClient>,
  organizationId: string,
  filters: NonNullable<RequestBody["transaction_filters"]>,
) {
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 100;
  const transactionType = filters.transaction_type ?? "all";
  const includePayments = transactionType === "all" || transactionType === "PAYMENT";
  const includeSettlements = transactionType === "all" || transactionType === "SETTLEMENT" || transactionType === "REVERSAL";
  const includeFees = transactionType === "all" || transactionType === "FEE" || transactionType === "REVERSAL";
  const transactions = includePayments ? await fetchAll((from, to) => {
    let query = client.from("payment_transactions")
      .select("id, order_id, provider, provider_transaction_id, provider_reference, payment_method, currency, gross_amount, provider_status, verified_at, created_at")
      .eq("organization_id", organizationId);
    if (filters.from) query = query.gte("created_at", `${filters.from}T00:00:00.000Z`);
    if (filters.to) {
      const exclusiveEnd = new Date(`${filters.to}T00:00:00.000Z`);
      exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
      query = query.lt("created_at", exclusiveEnd.toISOString());
    }
    if (filters.provider && filters.provider !== "all") query = query.eq("provider", filters.provider);
    return query.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to);
  }) : [];
  const [historySettlements, historyFees] = await Promise.all([
    includeSettlements ? fetchAll((from, to) => {
      let query = client.from("settlement_records")
        .select("id, provider, provider_settlement_id, currency, gross_amount, provider_fees, platform_fees, net_amount, status, settled_at, reported_at")
        .eq("organization_id", organizationId);
      if (filters.from) query = query.gte("reported_at", `${filters.from}T00:00:00.000Z`);
      if (filters.to) {
        const exclusiveEnd = new Date(`${filters.to}T00:00:00.000Z`);
        exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
        query = query.lt("reported_at", exclusiveEnd.toISOString());
      }
      if (filters.provider && filters.provider !== "all") query = query.eq("provider", filters.provider);
      if (transactionType === "REVERSAL") query = query.eq("status", "REVERSED");
      else if (transactionType === "SETTLEMENT") query = query.neq("status", "REVERSED");
      return query.order("reported_at", { ascending: false }).order("id", { ascending: false }).range(from, to);
    }) : Promise.resolve([]),
    includeFees ? fetchAll((from, to) => {
      let query = client.from("platform_fee_transactions")
        .select("id, provider, fee_amount, collected_amount, provider_processing_fee, status, payment_transaction_id, currency, collection_method, provider_settlement_reference, collected_at, reversal_reference, created_at")
        .eq("organization_id", organizationId);
      if (filters.from) query = query.gte("created_at", `${filters.from}T00:00:00.000Z`);
      if (filters.to) {
        const exclusiveEnd = new Date(`${filters.to}T00:00:00.000Z`);
        exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
        query = query.lt("created_at", exclusiveEnd.toISOString());
      }
      if (filters.provider && filters.provider !== "all") query = query.eq("provider", filters.provider);
      if (transactionType === "REVERSAL") query = query.eq("status", "REVERSED");
      else if (transactionType === "FEE") query = query.neq("status", "REVERSED");
      return query.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to);
    }) : Promise.resolve([]),
  ]);
  const transactionIds = transactions.map((row) => String(row.id));
  const orderIds = [...new Set(transactions.map((row) => String(row.order_id)))];
  const providerTransactionIds = [...new Set(transactions.map((row) => String(row.provider_transaction_id)))];
  const [orders, settlementItems, fees, events, exceptions] = await Promise.all([
    fetchByIds(orderIds, (ids, from, to) => client.from("orders")
      .select("id, reference_id, branch_name")
      .eq("organization_id", organizationId)
      .in("id", ids)
      .range(from, to)),
    Promise.all([
      fetchByIds(transactionIds, (ids, from, to) => client.from("settlement_record_items")
        .select("id, settlement_record_id, payment_transaction_id, provider_transaction_id, gross_amount, provider_fees, platform_fees, net_amount")
        .eq("organization_id", organizationId)
        .in("payment_transaction_id", ids)
        .range(from, to)),
      fetchByIds(providerTransactionIds, (ids, from, to) => client.from("settlement_record_items")
        .select("id, settlement_record_id, payment_transaction_id, provider_transaction_id, gross_amount, provider_fees, platform_fees, net_amount")
        .eq("organization_id", organizationId)
        .in("provider_transaction_id", ids)
        .range(from, to)),
    ]).then(([linked, byProviderReference]) =>
      [...new Map([...linked, ...byProviderReference].map((item) => [String(item.id), item])).values()]),
    fetchByIds(transactionIds, (ids, from, to) => client.from("platform_fee_transactions")
      .select("id, provider, fee_amount, collected_amount, provider_processing_fee, status, payment_transaction_id, currency, collection_method, provider_settlement_reference, created_at")
      .eq("organization_id", organizationId)
      .in("payment_transaction_id", ids)
      .range(from, to)),
    fetchByIds(transactionIds, (ids, from, to) => client.from("provider_events")
      .select("id, provider, provider_event_id, event_type, related_transaction_id, processing_status, received_at, processed_at")
      .eq("organization_id", organizationId)
      .in("related_transaction_id", ids)
      .range(from, to)),
    fetchByIds(transactionIds, (ids, from, to) => client.from("financial_reconciliation_exceptions")
      .select("id, source_id, status")
      .eq("organization_id", organizationId)
      .eq("status", "OPEN")
      .in("source_id", ids)
      .range(from, to)),
  ]);
  const feePaymentIds = [...new Set(historyFees
    .map((fee) => fee.payment_transaction_id)
    .filter((id): id is string => Boolean(id))
    .map(String))];
  const historySourceIds = [...new Set([
    ...historySettlements.map((row) => String(row.id)),
    ...historyFees.map((row) => String(row.id)),
  ])];
  const [feePayments, historyExceptions] = await Promise.all([
    fetchByIds(feePaymentIds, (ids, from, to) => client.from("payment_transactions")
      .select("id, order_id, provider_transaction_id, provider_reference")
      .eq("organization_id", organizationId)
      .in("id", ids)
      .range(from, to)),
    fetchByIds(historySourceIds, (ids, from, to) => client.from("financial_reconciliation_exceptions")
      .select("id, source_id, status")
      .eq("organization_id", organizationId)
      .eq("status", "OPEN")
      .in("source_id", ids)
      .range(from, to)),
  ]);
  const feeOrderIds = [...new Set(feePayments.map((row) => String(row.order_id)))];
  const feeOrders = await fetchByIds(feeOrderIds, (ids, from, to) => client.from("orders")
    .select("id, reference_id, branch_name")
    .eq("organization_id", organizationId)
    .in("id", ids)
    .range(from, to));
  const settlementIds = [...new Set(settlementItems.map((item) => String(item.settlement_record_id)))];
  const settlements = await fetchByIds(settlementIds, (ids, from, to) => client.from("settlement_records")
    .select("id, provider, provider_settlement_id, currency, status, settled_at, reported_at")
    .eq("organization_id", organizationId)
    .in("id", ids)
    .range(from, to));
  const orderById = new Map([...orders, ...feeOrders].map((row) => [String(row.id), row]));
  const settlementById = new Map(settlements.map((row) => [String(row.id), row]));
  const feeByTransactionId = new Map(fees.map((fee) => [String(fee.payment_transaction_id), fee]));
  const openExceptionIds = new Set(exceptions.map((exception) => String(exception.source_id)));
  const paymentById = new Map(feePayments.map((row) => [String(row.id), row]));
  const historyExceptionIds = new Set(historyExceptions.map((exception) => String(exception.source_id)));
  const paymentRows = transactions.map((transaction) => {
    const order = orderById.get(String(transaction.order_id));
    const item = settlementItems.find((candidate) =>
      candidate.payment_transaction_id === transaction.id ||
      (candidate.provider_transaction_id === transaction.provider_transaction_id &&
        settlementById.get(String(candidate.settlement_record_id))?.provider === transaction.provider));
    const settlement = item ? settlementById.get(String(item.settlement_record_id)) : null;
    const fee = feeByTransactionId.get(String(transaction.id));
    return {
      id: String(transaction.id),
      transaction_type: "PAYMENT",
      provider: String(transaction.provider),
      provider_transaction_id: String(transaction.provider_transaction_id),
      provider_reference: transaction.provider_reference,
      payment_method: String(transaction.payment_method),
      amount: String(transaction.gross_amount),
      currency: String(transaction.currency),
      created_at: String(transaction.created_at),
      verified_at: String(transaction.verified_at),
      provider_status: String(transaction.provider_status),
      order_id: String(transaction.order_id),
      order_reference: order?.reference_id ?? null,
      branch_name: order?.branch_name ?? null,
      settlement_status: String(settlement?.status ?? "NOT_REPORTED"),
      settlement_reference: settlement?.provider_settlement_id ?? null,
      settled_net_amount: settlement?.status === "SETTLED" ? item?.net_amount ?? null : null,
      provider_fee: item?.provider_fees ?? fee?.provider_processing_fee ?? null,
      tapkobo_fee: fee?.fee_amount ?? null,
      tapkobo_fee_status: fee?.status ?? null,
      fee_collection_method: fee?.collection_method ?? null,
      fee_provider_settlement_reference: fee?.provider_settlement_reference ?? null,
      reconciliation_status: openExceptionIds.has(String(transaction.id))
        ? "OPEN_EXCEPTION"
        : "NO_OPEN_EXCEPTION_RECORDED",
      event_timeline: [
        {
          event: "Payment independently verified",
          status: String(transaction.provider_status),
          occurred_at: String(transaction.verified_at),
          source: String(transaction.provider),
          reference: transaction.provider_reference ?? String(transaction.provider_transaction_id),
        },
        ...events.filter((event) => event.related_transaction_id === transaction.id)
          .map((event) => ({
            event: String(event.event_type),
            status: String(event.processing_status),
            occurred_at: String(event.processed_at ?? event.received_at),
            source: String(event.provider),
            reference: String(event.provider_event_id),
          })),
        ...(settlement ? [{
          event: "Provider settlement record",
          status: String(settlement.status),
          occurred_at: String(settlement.settled_at ?? settlement.reported_at),
          source: String(settlement.provider),
          reference: String(settlement.provider_settlement_id),
        }] : []),
        ...(fee ? [{
          event: "Stallo fee lifecycle",
          status: String(fee.status),
          occurred_at: String(fee.created_at),
          source: String(fee.collection_method ?? "Stallo fee record"),
          reference: fee.provider_settlement_reference,
        }] : []),
      ].sort((left, right) => String(left.occurred_at).localeCompare(String(right.occurred_at))),
    };
  });
  const settlementRows = historySettlements.map((settlement) => ({
    id: String(settlement.id),
    transaction_type: settlement.status === "REVERSED" ? "REVERSAL" : "SETTLEMENT",
    provider: String(settlement.provider),
    provider_transaction_id: String(settlement.provider_settlement_id),
    provider_reference: String(settlement.provider_settlement_id),
    payment_method: "SETTLEMENT",
    amount: String(settlement.gross_amount),
    currency: String(settlement.currency),
    created_at: String(settlement.reported_at),
    verified_at: "",
    provider_status: String(settlement.status),
    order_id: "",
    order_reference: null,
    branch_name: null,
    settlement_status: String(settlement.status),
    settlement_reference: String(settlement.provider_settlement_id),
    settled_net_amount: settlement.status === "SETTLED" ? settlement.net_amount : null,
    provider_fee: String(settlement.provider_fees),
    tapkobo_fee: String(settlement.platform_fees),
    tapkobo_fee_status: settlement.status === "SETTLED" ? "PROVIDER_REPORTED" : "NOT_CONFIRMED",
    fee_collection_method: null,
    fee_provider_settlement_reference: null,
    reconciliation_status: historyExceptionIds.has(String(settlement.id))
      ? "OPEN_EXCEPTION"
      : "NO_OPEN_EXCEPTION_RECORDED",
    event_timeline: [{
      event: "Provider settlement record",
      status: String(settlement.status),
      occurred_at: String(settlement.settled_at ?? settlement.reported_at),
      source: String(settlement.provider),
      reference: String(settlement.provider_settlement_id),
    }],
  }));
  const feeRows = historyFees.map((fee) => {
    const payment = fee.payment_transaction_id ? paymentById.get(String(fee.payment_transaction_id)) : null;
    const order = payment ? orderById.get(String(payment.order_id)) : null;
    return {
      id: String(fee.id),
      transaction_type: fee.status === "REVERSED" ? "REVERSAL" : "FEE",
      provider: String(fee.provider ?? "Stallo"),
      provider_transaction_id: payment?.provider_transaction_id ?? String(fee.id),
      provider_reference: fee.provider_settlement_reference ?? payment?.provider_reference ?? null,
      payment_method: "PLATFORM_FEE",
      amount: String(fee.fee_amount),
      currency: String(fee.currency),
      created_at: String(fee.created_at),
      verified_at: "",
      provider_status: String(fee.status),
      order_id: payment?.order_id ? String(payment.order_id) : "",
      order_reference: order?.reference_id ?? null,
      branch_name: order?.branch_name ?? null,
      settlement_status: String(fee.status),
      settlement_reference: fee.provider_settlement_reference,
      settled_net_amount: null,
      provider_fee: fee.provider_processing_fee === null ? null : String(fee.provider_processing_fee),
      tapkobo_fee: String(fee.fee_amount),
      tapkobo_fee_status: String(fee.status),
      fee_collection_method: fee.collection_method,
      fee_provider_settlement_reference: fee.provider_settlement_reference,
      reconciliation_status: historyExceptionIds.has(String(fee.id))
        ? "OPEN_EXCEPTION"
        : "NO_OPEN_EXCEPTION_RECORDED",
      event_timeline: [
        {
          event: "Stallo fee lifecycle",
          status: String(fee.status),
          occurred_at: String(fee.created_at),
          source: String(fee.collection_method ?? "Stallo fee record"),
          reference: fee.provider_settlement_reference ?? String(fee.id),
        },
        ...(fee.collected_at ? [{
          event: "Fee collection confirmed",
          status: "COLLECTED",
          occurred_at: String(fee.collected_at),
          source: String(fee.collection_method ?? "Provider settlement"),
          reference: fee.provider_settlement_reference,
        }] : []),
        ...(fee.reversal_reference ? [{
          event: "Fee reversal",
          status: "REVERSED",
          occurred_at: String(fee.created_at),
          source: "Provider",
          reference: String(fee.reversal_reference),
        }] : []),
      ],
    };
  });
  const allRows = [...paymentRows, ...settlementRows, ...feeRows]
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
  const rows = allRows.filter((transaction) => {
    const reference = `${transaction.provider_reference ?? ""} ${transaction.provider_transaction_id} ${transaction.order_reference ?? ""} ${transaction.order_id}`.toLowerCase();
    return (transactionType === "all" || transaction.transaction_type === transactionType) &&
      (!filters.search || reference.includes(filters.search.trim().toLowerCase())) &&
      (!filters.branch || filters.branch === "all" || transaction.branch_name === filters.branch) &&
      (!filters.status || filters.status === "all" || transaction.settlement_status === filters.status);
  });
  const branches = [...new Set(allRows.map((row) => row.branch_name).filter((name): name is string => Boolean(name)))].sort();
  const providers = [...new Set(allRows.map((row) => String(row.provider)))].sort();
  return {
    rows: rows.slice(offset, offset + limit),
    total: rows.length,
    offset,
    limit,
    has_more: offset + limit < rows.length,
    providers,
    branches,
    settlement_statuses: [...new Set(allRows.map((row) => row.settlement_status))].sort(),
    as_of: new Date().toISOString(),
  };
}

async function fetchByIds<T>(
  ids: string[],
  queryForIds: (ids: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let index = 0; index < ids.length; index += 200) {
    const chunk = ids.slice(index, index + 200);
    rows.push(...await fetchAll((from, to) => queryForIds(chunk, from, to)));
  }
  return rows;
}

function validateTransactionFilters(
  filters: RequestBody["transaction_filters"],
): string | null {
  if (filters === undefined) return null;
  if (typeof filters !== "object" || filters === null) return "invalid_transaction_filters";
  const { search, provider, branch, status, from, to, offset, limit } = filters;
  const validDate = (value: string | undefined) => {
    if (value === undefined) return true;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if ((search !== undefined && (typeof search !== "string" || search.length > 100)) ||
    (provider !== undefined && (typeof provider !== "string" || provider.length > 64)) ||
    (branch !== undefined && (typeof branch !== "string" || branch.length > 128)) ||
    (status !== undefined && (typeof status !== "string" || !["all", "NOT_REPORTED", "REPORTED", "PROCESSING", "SETTLED", "FAILED", "REVERSED", "CALCULATED", "PENDING", "COLLECTED", "ADJUSTED"].includes(status))) ||
    (filters.transaction_type !== undefined && (typeof filters.transaction_type !== "string" ||
      !["all", "PAYMENT", "SETTLEMENT", "FEE", "REVERSAL"].includes(filters.transaction_type))) ||
    !validDate(from) || !validDate(to) ||
    (from && to && from > to) ||
    (offset !== undefined && (!Number.isInteger(offset) || offset < 0 || offset > 100_000)) ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))) {
    return "invalid_transaction_filters";
  }
  return null;
}

async function fetchAll<T>(
  queryForRange: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await queryForRange(offset, offset + pageSize - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
    if (rows.length >= 100_000) throw new Error("Reconciliation exceeded its 100,000-record safety limit; narrow the data window before retrying.");
  }
}

function countExamined(data: Awaited<ReturnType<typeof loadRecords>>): number {
  return data.orders.length + data.intents.length + data.transactions.length +
    data.events.length + data.settlements.length + data.settlementItems.length +
    data.fees.length + data.unmatched.length + data.journals.length +
    data.ledgerTransactions.length;
}

async function requireFinancialAccess(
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

function validReason(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= 10 && value.trim().length <= 1000;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isText(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.trim().length >= min && value.trim().length <= max;
}

function isCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

function isMoney(value: unknown): value is string {
  return typeof value === "string" &&
    /^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value) &&
    /[1-9]/.test(value.replace(".", ""));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
