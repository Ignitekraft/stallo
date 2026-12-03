export interface ReconciliationFinding {
  fingerprint: string;
  exception_type: string;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  provider: string | null;
  summary: string;
  source_type: string | null;
  source_id: string | null;
  evidence: Record<string, unknown>;
}

type Row = Record<string, unknown>;

export interface ReconciliationInput {
  orders: Row[];
  intents: Row[];
  transactions: Row[];
  events: Row[];
  settlements: Row[];
  settlementItems: Row[];
  fees: Row[];
  unmatched: Row[];
  journals: Row[];
  journalLines: Row[];
  ledgerTransactions: Row[];
  ledgerEntries: Row[];
  manualPaymentOrderIds?: string[];
  accountMappings?: string[];
  now?: number;
}

const dayMs = 24 * 60 * 60 * 1000;
const cashMethods = new Set(["CASH", "CASH_ON_DELIVERY"]);

export function canAccessFinancialOrganization(
  requestedOrganizationId: string,
  memberOrganizationId: string | null,
  isPlatformAdmin: boolean,
): boolean {
  return isPlatformAdmin || requestedOrganizationId === memberOrganizationId;
}

export function analyzeReconciliation(input: ReconciliationInput): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = [];
  const now = input.now ?? Date.now();
  const transactionsByIntent = new Map<string, Row[]>();
  const transactionsByOrder = new Map<string, Row[]>();
  for (const transaction of input.transactions) {
    addToMap(transactionsByIntent, text(transaction.payment_intent_id), transaction);
    addToMap(transactionsByOrder, text(transaction.order_id), transaction);
  }

  const verifiedIntentIds = new Set(input.transactions.map((row) => text(row.payment_intent_id)).filter(Boolean));
  const manualPaymentOrderIds = new Set((input.manualPaymentOrderIds ?? []).map(text).filter(Boolean));
  for (const intent of input.intents) {
    const id = text(intent.id);
    if (intent.status === "SUCCEEDED" && id && !verifiedIntentIds.has(id)) {
      findings.push(finding("ORDER_PAID_WITHOUT_VERIFIED_PAYMENT", "CRITICAL",
        "A successful payment intent has no persisted verified provider transaction.",
        "payment_intent", id, text(intent.provider), { intent_id: id, status: intent.status }));
    }
    if (["PROCESSING", "REQUIRES_ACTION"].includes(text(intent.status)) &&
      isOlderThan(intent.expires_at, now, 0)) {
      findings.push(finding("EXPIRED_PAYMENT_INTENT", "MEDIUM",
        "A payment intent remains pending after its expiry time.",
        "payment_intent", id || null, text(intent.provider),
        { intent_id: id, expires_at: intent.expires_at ?? null }));
    }
  }
  const saleJournalOrderIds = new Set(input.journals
    .filter((journal) => journal.source_type === "ORDER_SALE" && journal.status === "POSTED")
    .map((journal) => text(journal.source_id)));
  for (const order of input.orders) {
    const amount = decimal(text(order.total_amount));
    if (["PAID", "DEBT"].includes(text(order.status)) && amount > 0n &&
      !saleJournalOrderIds.has(text(order.id))) {
      findings.push(finding("ACCOUNTING_JOURNAL_MISSING", "HIGH",
        "A completed order has no posted sales journal in the general ledger.",
        "order", text(order.id) || null, null, { order_id: order.id, status: order.status }));
    }
  }

  for (const order of input.orders) {
    if (order.status !== "PAID") continue;
    const orderId = text(order.id);
    const method = text(order.payment_method).toUpperCase();
    if (
      orderId &&
      !cashMethods.has(method) &&
      !manualPaymentOrderIds.has(orderId) &&
      !(transactionsByOrder.get(orderId)?.length)
    ) {
      findings.push(finding("ORDER_PAID_WITHOUT_VERIFIED_PAYMENT", "CRITICAL",
        "A digitally paid order has no verified provider transaction.",
        "order", orderId, null, { order_id: orderId, payment_method: method }));
    }
  }
  for (const order of input.orders) {
    if (order.status !== "PENDING") continue;
    const orderId = text(order.id);
    const related = orderId ? transactionsByOrder.get(orderId) ?? [] : [];
    const received = related.reduce((sum, transaction) => sum + decimal(text(transaction.gross_amount)), 0n);
    const expected = decimal(text(order.total_amount));
    if (received > 0n && received < expected) {
      findings.push(finding("PARTIAL_PAYMENT", "HIGH",
        "Verified payment transactions total less than the pending order amount.",
        "order", orderId || null, null,
        { order_id: orderId, expected_amount: order.total_amount, verified_amount: formatDecimal(received) }));
    }
  }

  for (const transaction of input.transactions) {
    const id = text(transaction.id);
    const matchedItems = input.settlementItems.filter((item) =>
      text(item.payment_transaction_id) === id ||
      (text(item.provider_transaction_id) === text(transaction.provider_transaction_id) &&
        input.settlements.some((settlement) =>
          text(settlement.id) === text(item.settlement_record_id) &&
          text(settlement.provider) === text(transaction.provider))));
    if (!matchedItems.length && isOlderThan(transaction.verified_at, now, dayMs)) {
      findings.push(finding("SETTLEMENT_MISSING_OR_DELAYED", "MEDIUM",
        "No provider settlement item is recorded for this verified payment after 24 hours.",
        "payment_transaction", id || null, text(transaction.provider),
        { provider_transaction_id: transaction.provider_transaction_id ?? null,
          verified_at: transaction.verified_at ?? null }));
    }
  }

  const settlementIds = new Map<string, number>();
  const transactionSettlementIds = new Map<string, number>();
  for (const settlement of input.settlements) {
    const key = `${text(settlement.provider)}:${text(settlement.provider_settlement_id)}`;
    settlementIds.set(key, (settlementIds.get(key) ?? 0) + 1);
    if (["REVERSED", "FAILED"].includes(text(settlement.status))) {
      findings.push(finding("SETTLEMENT_REVERSED_OR_FAILED", "HIGH",
        `Provider settlement is ${text(settlement.status).toLowerCase()}.`,
        "settlement", text(settlement.id) || null, text(settlement.provider),
        { settlement_id: settlement.id, status: settlement.status }));
    } else if (["REPORTED", "PROCESSING"].includes(text(settlement.status)) &&
      isOlderThan(settlement.reported_at, now, dayMs)) {
      findings.push(finding("SETTLEMENT_MISSING_OR_DELAYED", "MEDIUM",
        "Provider settlement has remained unsettled for more than 24 hours.",
        "settlement", text(settlement.id) || null, text(settlement.provider),
        { settlement_id: settlement.id, status: settlement.status }));
    }
  }
  for (const item of input.settlementItems) {
    const provider = text(input.settlements.find((settlement) =>
      text(settlement.id) === text(item.settlement_record_id))?.provider);
    const key = JSON.stringify([provider, text(item.provider_transaction_id)]);
    transactionSettlementIds.set(key, (transactionSettlementIds.get(key) ?? 0) + 1);
  }
  for (const [key, count] of settlementIds) {
    if (count > 1) {
      const duplicate = input.settlements.find((settlement) =>
        `${text(settlement.provider)}:${text(settlement.provider_settlement_id)}` === key);
      findings.push(finding("DUPLICATE_SETTLEMENT", "HIGH",
        "Duplicate provider settlement identifiers were returned by the stored records.",
        "settlement", text(duplicate?.id) || null, text(duplicate?.provider),
        { provider_settlement_id: key, duplicate_count: count }));
    }
  }
  for (const [key, count] of transactionSettlementIds) {
    const [provider, providerTransactionId] = JSON.parse(key) as [string, string];
    if (!provider || !providerTransactionId || count < 2) continue;
    const duplicateItem = input.settlementItems.find((item) =>
      text(item.provider_transaction_id) === providerTransactionId &&
      text(input.settlements.find((settlement) =>
        text(settlement.id) === text(item.settlement_record_id))?.provider) === provider);
    findings.push(finding("DUPLICATE_SETTLEMENT", "HIGH",
      "A provider transaction appears in more than one settlement item.",
      "settlement_item", text(duplicateItem?.id) || null, provider,
      { provider_transaction_id: providerTransactionId, duplicate_count: count }));
  }

  for (const item of input.settlementItems) {
    if (!text(item.payment_transaction_id)) {
      findings.push(finding("UNMATCHED_SETTLEMENT_ITEM", "HIGH",
        "A provider settlement item has not been linked to a verified payment transaction.",
        "settlement_item", text(item.id) || null, null,
        { provider_transaction_id: item.provider_transaction_id ?? null }));
    }
    const expectedNet = decimal(text(item.gross_amount)) -
      decimal(text(item.provider_fees)) - decimal(text(item.platform_fees));
    if (expectedNet !== decimal(text(item.net_amount))) {
      findings.push(finding("SETTLEMENT_AMOUNT_DIFFERENCE", "HIGH",
        "Settlement item net differs from gross less provider and platform fees.",
        "settlement_item", text(item.id) || null, null,
        { settlement_item_id: item.id }));
    }
  }

  for (const fee of input.fees) {
    const status = text(fee.status);
    const id = text(fee.id);
    if (status === "PENDING" || status === "CALCULATED") {
      findings.push(finding("PLATFORM_FEE_NOT_COLLECTED", "MEDIUM",
        "A calculated Stallo fee has not been confirmed collected.",
        "platform_fee", id || null, text(fee.provider),
        { fee_id: id, fee_amount: fee.fee_amount, status }));
    } else if (status === "FAILED") {
      findings.push(finding("PLATFORM_FEE_COLLECTION_FAILED", "HIGH",
        "Stallo fee collection failed and remains outstanding.",
        "platform_fee", id || null, text(fee.provider),
        { fee_id: id, fee_amount: fee.fee_amount, status }));
    } else if (status === "REVERSED") {
      findings.push(finding("PLATFORM_FEE_REVERSED", "HIGH",
        "A previously collected Stallo fee was reversed.",
        "platform_fee", id || null, text(fee.provider),
        { fee_id: id, collected_amount: fee.collected_amount, status }));
    } else if (status === "ADJUSTED" &&
      decimal(text(fee.collected_amount)) !== decimal(text(fee.fee_amount))) {
      findings.push(finding("PLATFORM_FEE_AMOUNT_DIFFERENCE", "MEDIUM",
        "Provider-confirmed fee collection differs from the calculated fee.",
        "platform_fee", id || null, text(fee.provider),
        { fee_id: id, fee_amount: fee.fee_amount, collected_amount: fee.collected_amount }));
    }
  }

  for (const event of input.events) {
    if (Number(event.delivery_count ?? 1) > 1) {
      findings.push(finding("DUPLICATE_WEBHOOK", "LOW",
        "A provider webhook was delivered more than once; the event was idempotently deduplicated.",
        "provider_event", text(event.id) || null, text(event.provider),
        { provider_event_id: event.provider_event_id ?? null, delivery_count: event.delivery_count }));
    }
    if (event.processing_status === "FAILED") {
      findings.push(finding("WEBHOOK_PROCESSING_FAILED", "HIGH",
        "A provider event failed processing and requires investigation.",
        "provider_event", text(event.id) || null, text(event.provider),
        { provider_event_id: event.provider_event_id ?? null, error_code: event.error_code ?? null }));
    }
  }
  for (const unmatched of input.unmatched) {
    if (!unmatched.resolved_at) {
      findings.push(finding("PAYMENT_WITHOUT_MATCHING_ORDER", "HIGH",
        text(unmatched.match_reason) || "A verified provider payment has no safely matched order.",
        "unmatched_provider_transaction", text(unmatched.id) || null, text(unmatched.provider),
        { provider_transaction_id: unmatched.provider_transaction_id ?? null,
          amount: unmatched.amount, currency: unmatched.currency }));
    }
  }

  const linesByJournal = groupBy(input.journalLines, "journal_id");
  for (const journal of input.journals) {
    if (journal.status !== "POSTED") continue;
    const lines = linesByJournal.get(text(journal.id)) ?? [];
    const debits = lines.reduce((sum, line) => sum + decimal(text(line.debit)), 0n);
    const credits = lines.reduce((sum, line) => sum + decimal(text(line.credit)), 0n);
    if (debits !== credits || !lines.length) {
      findings.push(finding("ACCOUNTING_JOURNAL_UNBALANCED", "CRITICAL",
        "A posted general-ledger journal is empty or unbalanced.",
        "accounting_journal", text(journal.id) || null, null,
        { journal_id: journal.id, debit_total: formatDecimal(debits), credit_total: formatDecimal(credits) }));
    }
  }

  const linesByTransaction = groupBy(input.ledgerEntries, "transaction_id");
  const mappedCodes = new Set(input.accountMappings ?? []);
  for (const transaction of input.ledgerTransactions) {
    const lines = linesByTransaction.get(text(transaction.id)) ?? [];
    const debits = lines.filter((line) => line.entry_type === "DEBIT")
      .reduce((sum, line) => sum + decimal(text(line.amount)), 0n);
    const credits = lines.filter((line) => line.entry_type === "CREDIT")
      .reduce((sum, line) => sum + decimal(text(line.amount)), 0n);
    if (lines.length < 2 || debits <= 0n || debits !== credits) {
      findings.push(finding("FINANCIAL_LEDGER_UNBALANCED", "CRITICAL",
        "A posted financial-ledger transaction is empty or unbalanced.",
        "financial_ledger_transaction", text(transaction.id) || null, null,
        { transaction_id: transaction.id, debit_total: formatDecimal(debits), credit_total: formatDecimal(credits) }));
    }
    for (const line of lines) {
      const accountCode = text(line.account_code);
      if (accountCode && !mappedCodes.has(accountCode)) {
        findings.push(finding("ACCOUNTING_MAPPING_MISSING", "MEDIUM",
          `Financial-ledger account ${accountCode} has no mapping to the organization's accounting chart.`,
          "financial_ledger_transaction", text(transaction.id) || null, null,
          { transaction_id: transaction.id, account_code: accountCode },
          `ACCOUNTING_MAPPING_MISSING:financial_ledger_transaction:${text(transaction.id)}:${accountCode}`));
      }
    }
  }

  return findings;
}

export function sumExact(values: unknown[]): string {
  return formatDecimal(values.reduce((sum, value) => sum + decimal(text(value)), 0n));
}

export function subtractExact(left: unknown, right: unknown): string {
  const difference = decimal(text(left)) - decimal(text(right));
  return formatDecimal(difference > 0n ? difference : 0n);
}

function finding(
  exception_type: string,
  severity: ReconciliationFinding["severity"],
  summary: string,
  source_type: string | null,
  source_id: string | null,
  provider: string | null,
  evidence: Record<string, unknown>,
  fingerprint?: string,
): ReconciliationFinding {
  return {
    fingerprint: fingerprint ?? [exception_type, source_type, source_id].filter(Boolean).join(":"),
    exception_type,
    severity,
    provider: provider || null,
    summary,
    source_type,
    source_id,
    evidence,
  };
}

function groupBy(rows: Row[], key: string): Map<string, Row[]> {
  const result = new Map<string, Row[]>();
  for (const row of rows) addToMap(result, text(row[key]), row);
  return result;
}

function addToMap(map: Map<string, Row[]>, key: string, row: Row): void {
  if (!key) return;
  const list = map.get(key) ?? [];
  list.push(row);
  map.set(key, list);
}

function isOlderThan(value: unknown, now: number, ageMs: number): boolean {
  const timestamp = Date.parse(text(value));
  return Number.isFinite(timestamp) && timestamp <= now - ageMs;
}

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function decimal(value: string): bigint {
  if (!value || !/^-?\d+(?:\.\d{1,6})?$/.test(value)) return 0n;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace("-", "").split(".");
  const scaled = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  return negative ? -scaled : scaled;
}

function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 1_000_000n;
  const fraction = (absolute % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}
