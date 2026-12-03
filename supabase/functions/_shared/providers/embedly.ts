import type {
  PaymentInstruction,
  PaymentIntentRequest,
  PaymentProvider,
} from "./payment-provider.ts";
import type {
  MerchantAccountRequest,
  PayoutRequest,
  WalletBankingProvider,
  WalletTransactionQuery,
} from "./wallet-provider.ts";
import {
  ProviderProtocolError,
  ProviderRequestError,
  unsupported,
  type ProviderEvent,
  type ProviderMoney,
  type ProviderOperationResult,
  type ProviderSettlement,
  type ProviderTransaction,
} from "./types.ts";

type EmbedlyEnvironment = "staging" | "production";

interface EmbedlyConfig {
  apiKey: string;
  organizationId: string;
  organizationPrefixMappingId: string;
  environment: EmbedlyEnvironment;
}

function getEnv(name: string): string | undefined {
  const runtime = globalThis as typeof globalThis & {
    Deno?: { env?: { get(key: string): string | undefined } };
  };
  return runtime.Deno?.env?.get(name);
}

const PROVIDER = "embedly";
const CHECKOUT_BASE_URLS: Record<EmbedlyEnvironment, string> = {
  staging: "https://checkout-staging.embedly.ng/api/v1",
  production: "https://checkout-prod.embedly.ng/api/v1",
};
const WAAS_BASE_URLS: Record<EmbedlyEnvironment, string> = {
  staging: "https://waas-staging.embedly.ng/api/v1",
  production: "https://waas-prod.embedly.ng/api/v1",
};
const PAYOUT_BASE_URLS: Record<EmbedlyEnvironment, string> = {
  staging: "https://payout-staging.embedly.ng",
  production: "https://payout-prod.embedly.ng",
};

function readConfig(): EmbedlyConfig {
  const apiKey = getEnv("EMBEDLY_API_KEY");
  const organizationId = getEnv("EMBEDLY_ORGANIZATION_ID");
  const organizationPrefixMappingId = getEnv(
    "EMBEDLY_ORGANIZATION_PREFIX_MAPPING_ID",
  );
  const environment = getEnv("EMBEDLY_ENVIRONMENT") ?? "staging";

  if (!apiKey || !organizationId || !organizationPrefixMappingId) {
    throw new Error(
      "Embedly requires EMBEDLY_API_KEY, EMBEDLY_ORGANIZATION_ID, and EMBEDLY_ORGANIZATION_PREFIX_MAPPING_ID",
    );
  }
  if (environment !== "staging" && environment !== "production") {
    throw new Error("EMBEDLY_ENVIRONMENT must be staging or production");
  }

  return {
    apiKey,
    organizationId,
    organizationPrefixMappingId,
    environment,
  };
}

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProviderProtocolError(`Embedly returned an invalid ${name}`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ProviderProtocolError(`Embedly response is missing ${name}`);
  }
  return value;
}

function asAmount(value: unknown, name: string): string {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !Number.isFinite(Number(value))
  ) {
    throw new ProviderProtocolError(`Embedly response has invalid ${name}`);
  }
  return String(value);
}

function normalizeDecimal(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new ProviderProtocolError("Invalid decimal amount");
  const integer = match[2].replace(/^0+(?=\d)/, "");
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  const normalized = fraction ? `${integer}.${fraction}` : integer;
  return match[1] && normalized !== "0" ? `-${normalized}` : normalized;
}

function validateCurrency(currency: string): void {
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("Currency must be a three-letter uppercase code");
  }
  if (currency !== "NGN") {
    throw new Error(
      `Embedly ${currency} support has not been verified against the documented payment and payout contracts`,
    );
  }
}

function toProviderInteger(amount: string): number {
  if (!/^[1-9]\d*$/.test(amount)) {
    throw new Error(
      "Embedly documents integer amounts for payouts; fractional or non-positive amounts are not supported",
    );
  }
  const parsed = Number(amount);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("Amount exceeds the safe integer range supported by Embedly requests");
  }
  return parsed;
}

function getEnvelopeData(body: unknown): unknown {
  const envelope = asRecord(body, "response envelope");
  if (envelope.success === false || envelope.succeeded === false) {
    throw new ProviderRequestError(
      typeof envelope.message === "string"
        ? envelope.message
        : "Embedly request failed",
      typeof envelope.statusCode === "number" ? envelope.statusCode : 502,
      envelope.code == null ? undefined : String(envelope.code),
    );
  }
  if (!("data" in envelope)) {
    throw new ProviderProtocolError("Embedly response is missing data");
  }
  return envelope.data;
}

async function requestJson(
  baseUrl: string,
  path: string,
  apiKey: string,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "x-api-key": apiKey,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new ProviderProtocolError("Embedly returned a non-JSON response");
  }

  if (!response.ok) {
    const envelope = body && typeof body === "object"
      ? body as Record<string, unknown>
      : undefined;
    throw new ProviderRequestError(
      typeof envelope?.message === "string"
        ? envelope.message
        : `Embedly request failed with HTTP ${response.status}`,
      response.status,
      envelope?.code == null ? undefined : String(envelope.code),
    );
  }
  return getEnvelopeData(body);
}

function mapCheckoutTransaction(
  raw: unknown,
  currency: string,
): ProviderTransaction {
  const transaction = asRecord(raw, "checkout transaction");
  return {
    providerTransactionId: asString(transaction.id, "transaction id"),
    providerReference: typeof transaction.reference === "string"
      ? transaction.reference
      : null,
    status: typeof transaction.status === "string" ? transaction.status : null,
    amount: {
      amount: asAmount(transaction.amount, "transaction amount"),
      currency,
    },
    occurredAt: typeof transaction.completedAt === "string"
      ? transaction.completedAt
      : typeof transaction.createdAt === "string"
      ? transaction.createdAt
      : null,
  };
}

function mapWebhookEvent(
  body: unknown,
  rawBody: string,
): ProviderEvent {
  const envelope = asRecord(body, "webhook");
  const eventType = envelope.event;
  if (
    eventType !== "checkout.payment.success" &&
    eventType !== "payout" &&
    eventType !== "nip"
  ) {
    throw new ProviderProtocolError(
      "Embedly webhook event type is not a documented payment or transfer event",
    );
  }
  const data = asRecord(envelope.data, "webhook data");
  const eventId = eventType === "checkout.payment.success"
    ? typeof data.reference === "string"
      ? data.reference
      : typeof data.transactionId === "string"
      ? data.transactionId
      : null
    : typeof data.paymentReference === "string"
    ? data.paymentReference
    : typeof data.reference === "string"
    ? data.reference
    : null;
  if (!eventId) {
    throw new ProviderProtocolError(
      "Embedly webhook has no documented transaction reference",
    );
  }
  if (
    eventType !== "nip" &&
    String(data.status).toLowerCase() !== "success"
  ) {
    throw new ProviderProtocolError(
      "Embedly webhook does not report a successful transaction",
    );
  }
  const currency = typeof data.currency === "string" ? data.currency : "NGN";
  validateCurrency(currency);
  const transactionId = eventType === "checkout.payment.success"
    ? asString(data.transactionId, "transaction id")
    : eventId;
  const event: ProviderEvent = {
    providerEventId: eventId,
    eventType: String(eventType),
    paymentIntentReference: typeof data.checkoutRef === "string"
      ? data.checkoutRef
      : null,
    transaction: {
      providerTransactionId: transactionId,
      providerReference: typeof data.reference === "string"
        ? data.reference
        : typeof data.paymentReference === "string"
        ? data.paymentReference
        : typeof data.checkoutRef === "string"
        ? data.checkoutRef
        : null,
      status: typeof data.status === "string" ? data.status : null,
      amount: { amount: asAmount(data.amount, "webhook amount"), currency },
      occurredAt: typeof data.createdAt === "string"
        ? data.createdAt
        : typeof data.dateOfTransaction === "string"
        ? data.dateOfTransaction
        : null,
    },
    receivedAt: new Date().toISOString(),
  };
  if (!rawBody) throw new ProviderProtocolError("Webhook body is empty");
  return event;
}

function hexToBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{128}$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function verifyWebhookSignature(
  rawBody: string,
  signature: string | null,
  apiKey: string,
): Promise<boolean> {
  const supplied = signature ? hexToBytes(signature) : null;
  if (!supplied || !rawBody) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(apiKey),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const expected = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)),
  );
  let difference = supplied.length ^ expected.length;
  for (let i = 0; i < Math.min(supplied.length, expected.length); i++) {
    difference |= supplied[i] ^ expected[i];
  }
  return difference === 0;
}

export class EmbedlyAdapter implements PaymentProvider, WalletBankingProvider {
  readonly provider = PROVIDER;
  readonly idempotencyGuarantees = {
    createPaymentIntent: false,
    initiatePayout: false,
    refund: false,
    collectPlatformFee: false,
  } as const;
  readonly paymentCapabilities = {
    createPaymentIntent: true,
    generateQrPayload: false,
    verifyPayment: true,
    processWebhook: true,
    getTransaction: false,
    getSettlement: false,
    refund: false,
  } as const;
  readonly walletCapabilities = {
    requestMerchantAccount: false,
    getAccountStatus: false,
    getBalance: true,
    getTransactionHistory: true,
    initiatePayout: true,
    verifyTransaction: true,
    processProviderEvent: true,
    getSettlement: false,
    collectPlatformFee: false,
  } as const;
  private readonly config: EmbedlyConfig;

  constructor(config: EmbedlyConfig = readConfig()) {
    this.config = config;
  }

  async createPaymentIntent(
    request: PaymentIntentRequest,
  ): Promise<ProviderOperationResult<PaymentInstruction>> {
    validateCurrency(request.expectedAmount.currency);
    const amountText = normalizeDecimal(request.expectedAmount.amount);
    if (!/^\d+$/.test(amountText)) {
      throw new Error(
        "Embedly checkout is configured for integer amounts until its fractional currency rules are confirmed",
      );
    }
    const amount = Number(amountText);
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(amount)) {
      throw new Error(
        "Embedly checkout amount must be a positive safe integer",
      );
    }
    const expiryDurationMinutes = request.expiresAt
      ? (Date.parse(request.expiresAt) - Date.now()) / 60_000
      : 30;
    if (
      !Number.isInteger(expiryDurationMinutes) ||
      expiryDurationMinutes <= 0
    ) {
      throw new Error(
        "Embedly checkout expiration must be a future whole number of minutes",
      );
    }
    const body = await requestJson(
      CHECKOUT_BASE_URLS[this.config.environment],
      "/checkout-wallet",
      this.config.apiKey,
      {
        method: "POST",
        body: JSON.stringify({
          organizationId: this.config.organizationId,
          expectedAmount: amount,
          organizationPrefixMappingId: this.config.organizationPrefixMappingId,
          expiryDurationMinutes,
          invoiceReference: request.idempotencyKey,
          description: `Stallo order ${request.orderId}`,
          currencyCode: request.expectedAmount.currency,
          customerName: request.customerName,
          customerEmail: request.customerEmail,
        }),
      },
    );
    const wallet = asRecord(body, "checkout wallet");
    return {
      supported: true,
      value: {
        providerIntentId: asString(wallet.id, "checkout wallet id"),
        providerReference: asString(
          wallet.checkoutRef ?? wallet.invoiceReference,
          "checkout reference",
        ),
        paymentAccountNumber: asString(wallet.walletNumber, "wallet number"),
        expiresAt: asString(wallet.expiresAt, "wallet expiration"),
        amount: request.expectedAmount,
      },
    };
  }

  generateQrPayload(
    _intent: PaymentInstruction,
  ): Promise<ProviderOperationResult<{ payload: string; format: string }>> {
    return Promise.resolve(unsupported(
      this.provider,
      "generateQrPayload",
      "Embedly's reviewed checkout documentation provides a temporary bank-transfer wallet, not a documented QR payload. Do not represent this as native NQR.",
    ));
  }

  async verifyPayment(
    intent: PaymentInstruction,
    _providerTransactionId?: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    const query = new URLSearchParams({
      organizationId: this.config.organizationId,
    });
    const response = await requestJson(
      CHECKOUT_BASE_URLS[this.config.environment],
      `/checkout-wallet/${encodeURIComponent(intent.providerIntentId)}/transactions?${query}`,
      this.config.apiKey,
    );
    const result = asRecord(response, "checkout transaction result");
    const transactions = Array.isArray(result.transactions)
      ? result.transactions
      : [];
    const walletHistories = Array.isArray(result.walletHistories)
      ? result.walletHistories
      : [];
    const matchedHistory = walletHistories.find((raw) => {
      if (!raw || typeof raw !== "object") return false;
      const history = asRecord(raw, "checkout wallet history");
      return history.checkoutRef === intent.providerReference;
    });
    const historyTransactionId = matchedHistory &&
        typeof matchedHistory === "object"
      ? asRecord(matchedHistory, "checkout wallet history").transactionId
      : null;
    const expectedReferences = new Set([
      intent.providerReference,
      intent.providerIntentId,
    ]);
    const found = transactions.find((item) => {
      if (!item || typeof item !== "object") return false;
      const candidate = asRecord(item, "checkout transaction");
      const candidateReference = typeof candidate.reference === "string"
        ? candidate.reference
        : "";
      return (typeof historyTransactionId === "string" &&
          candidate.id === historyTransactionId) ||
        expectedReferences.has(candidateReference) ||
        candidate.id === intent.providerReference;
    });
    if (!found) {
      throw new ProviderProtocolError(
        "No transaction matching the checkout reference was returned by Embedly",
      );
    }
    const transaction = mapCheckoutTransaction(found, intent.amount.currency);
    if (!transaction.status || !transaction.amount) {
      throw new ProviderProtocolError(
        "Embedly checkout transaction omitted its status or amount",
      );
    }
    if (transaction.status.toLowerCase() !== "completed") {
      throw new ProviderRequestError(
        "Embedly checkout transaction is not completed",
        409,
      );
    }
    if (
      normalizeDecimal(transaction.amount.amount) !==
      normalizeDecimal(intent.amount.amount)
    ) {
      throw new ProviderProtocolError(
        "Embedly transaction amount does not match the payment intent",
      );
    }
    return { supported: true, value: transaction };
  }

  async processWebhook(
    rawBody: string,
    signature: string | null,
  ): Promise<ProviderOperationResult<ProviderEvent>> {
    if (!await verifyWebhookSignature(rawBody, signature, this.config.apiKey)) {
      throw new ProviderRequestError("Invalid Embedly webhook signature", 401);
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new ProviderProtocolError("Embedly webhook body is not valid JSON");
    }
    return {
      supported: true,
      value: mapWebhookEvent(body, rawBody),
    };
  }

  getTransaction(
    _transactionId: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    return Promise.resolve(unsupported(
      this.provider,
      "getTransaction",
      "Embedly's documented checkout transaction lookup requires a checkout wallet ID and is available through verifyPayment.",
    ));
  }

  getSettlement(
    _settlementId: string,
  ): Promise<ProviderOperationResult<ProviderSettlement>> {
    return Promise.resolve(unsupported(
      this.provider,
      "getSettlement",
      "No authoritative settlement-report API was found in Embedly's reviewed documentation.",
    ));
  }

  refund(
    _transactionId: string,
    _amount: ProviderMoney,
    _idempotencyKey: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    return Promise.resolve(unsupported(
      this.provider,
      "refund",
      "No refund operation was found in Embedly's reviewed documentation.",
    ));
  }

  requestMerchantAccount(
    _request: MerchantAccountRequest,
  ): Promise<ProviderOperationResult<never>> {
    return Promise.resolve(unsupported(
      this.provider,
      "requestMerchantAccount",
      "Embedly's wallet API creates wallets for pre-existing Embedly customers; it does not document a Stallo merchant account-creation flow.",
    ));
  }

  getAccountStatus(): Promise<ProviderOperationResult<never>> {
    return Promise.resolve(unsupported(
      this.provider,
      "getAccountStatus",
      "The documented wallet-details response does not expose a provider account status.",
    ));
  }

  async getBalance(
    accountId: string,
    currency: string,
  ): Promise<ProviderOperationResult<{
    available: ProviderMoney;
    ledger: ProviderMoney;
  }>> {
    validateCurrency(currency);
    const raw = await requestJson(
      WAAS_BASE_URLS[this.config.environment],
      `/wallets/get/wallet/${encodeURIComponent(accountId)}`,
      this.config.apiKey,
    );
    const wallet = asRecord(raw, "wallet details");
    const currencyId = getEnv(`EMBEDLY_${currency}_CURRENCY_ID`);
    if (!currencyId || wallet.currencyId !== currencyId) {
      throw new ProviderProtocolError(
        `No verified Embedly currency-id mapping is configured for ${currency}`,
      );
    }
    return {
      supported: true,
      value: {
        available: {
          amount: asAmount(wallet.availableBalance, "available balance"),
          currency,
        },
        ledger: {
          amount: asAmount(wallet.ledgerBalance, "ledger balance"),
          currency,
        },
      },
    };
  }

  async getTransactionHistory(
    query: WalletTransactionQuery,
  ): Promise<ProviderOperationResult<ProviderTransaction[]>> {
    validateCurrency(query.currency);
    const params = new URLSearchParams({
      walletId: query.accountId,
      From: query.from,
      To: query.to,
    });
    if (query.page !== undefined) params.set("PageNumber", String(query.page));
    if (query.pageSize !== undefined) params.set("PageSize", String(query.pageSize));
    const response = await requestJson(
      WAAS_BASE_URLS[this.config.environment],
      `/wallets/history?${params}`,
      this.config.apiKey,
    );
    const result = asRecord(response, "wallet history");
    const histories = result.walletHistories;
    if (!Array.isArray(histories)) {
      throw new ProviderProtocolError(
        "Embedly wallet history response is missing walletHistories",
      );
    }
    return {
      supported: true,
      value: histories.map((raw) => {
        const item = asRecord(raw, "wallet history item");
        return {
          providerTransactionId: asString(item.transactionId, "transaction id"),
          providerReference: typeof item.transactionReference === "string"
            ? item.transactionReference
            : null,
          status: null,
          amount: {
            amount: asAmount(item.amount, "transaction amount"),
            currency: query.currency,
          },
          occurredAt: typeof item.dateCreated === "string"
            ? item.dateCreated
            : null,
        };
      }),
    };
  }

  async initiatePayout(
    request: PayoutRequest,
  ): Promise<ProviderOperationResult<{ providerTransactionId: string }>> {
    validateCurrency(request.currency);
    if (
      this.config.environment === "staging" &&
      request.stagingStatus === undefined
    ) {
      throw new Error(
        "Embedly staging payouts require an explicit stagingStatus of success or failed",
      );
    }
    if (!getEnv(`EMBEDLY_${request.currency}_CURRENCY_ID`)) {
      throw new Error(
        `EMBEDLY_${request.currency}_CURRENCY_ID must be configured before payouts can use ${request.currency}`,
      );
    }
    if (request.currencyId !== getEnv(`EMBEDLY_${request.currency}_CURRENCY_ID`)) {
      throw new Error("Payout currency ID does not match the configured currency mapping");
    }
    const data = await requestJson(
      PAYOUT_BASE_URLS[this.config.environment],
      "/api/Payout/inter-bank-transfer",
      this.config.apiKey,
      {
        method: "POST",
        body: JSON.stringify({
          destinationBankCode: request.destinationBankCode,
          destinationAccountNumber: request.destinationAccountNumber,
          destinationAccountName: request.destinationAccountName,
          sourceAccountNumber: request.sourceAccountNumber,
          sourceAccountName: request.sourceAccountName,
          remarks: request.remarks,
          amount: toProviderInteger(request.amount),
          currencyId: request.currencyId,
          customerTransactionReference: request.customerTransactionReference,
          ...(this.config.environment === "staging"
            ? { stagingStatus: request.stagingStatus }
            : {}),
        }),
      },
    );
    if (typeof data !== "string" || !data) {
      throw new ProviderProtocolError(
        "Embedly payout response did not include its transaction reference",
      );
    }
    return {
      supported: true,
      value: { providerTransactionId: data },
    };
  }

  async verifyTransaction(
    transactionId: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    const raw = await requestJson(
      PAYOUT_BASE_URLS[this.config.environment],
      `/api/Payout/status/${encodeURIComponent(transactionId)}`,
      this.config.apiKey,
    );
    const result = asRecord(raw, "payout status");
    const status = asString(result.status, "payout status");
    return {
      supported: true,
      value: {
        providerTransactionId: asString(
          result.transactionReference,
          "transaction reference",
        ),
        providerReference: transactionId,
        status,
        amount: null,
        occurredAt: null,
      },
    };
  }

  async processProviderEvent(
    rawBody: string,
    signature: string | null,
  ): Promise<ProviderOperationResult<ProviderEvent>> {
    return this.processWebhook(rawBody, signature);
  }

  collectPlatformFee(
    _transactionId: string,
    _fee: ProviderMoney,
  ): Promise<ProviderOperationResult<{ providerFeeReference: string }>> {
    return Promise.resolve(unsupported(
      this.provider,
      "collectPlatformFee",
      "Embedly documents checkout split configuration, but not a Stallo-authorized platform-fee collection contract.",
    ));
  }
}
