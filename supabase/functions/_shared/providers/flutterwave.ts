import type {
  PaymentInstruction,
  PaymentIntentRequest,
  PaymentProvider,
} from "./payment-provider.ts";
import {
  ProviderAuthenticationError,
  ProviderProtocolError,
  ProviderRequestError,
  unsupported,
  type ProviderEvent,
  type ProviderOperationResult,
  type ProviderSettlement,
  type ProviderSettlementTransaction,
  type ProviderTransaction,
} from "./types.ts";

interface FlutterwaveConfig {
  secretKey: string;
  secretHash: string;
}

function optionalEnv(name: string): string | undefined {
  return typeof Deno === "undefined" ? undefined : Deno.env.get(name) ?? undefined;
}

export interface FlutterwaveSubaccountRequest {
  businessName: string;
  businessEmail?: string;
  businessMobile?: string;
  settlementBank: string;
  accountNumber: string;
  currency?: string;
  country?: string;
  splitType?: "percentage" | "flat";
  splitValue?: number;
}

export interface FlutterwaveSubaccountUpdate {
  businessName?: string;
  businessEmail?: string;
  accountNumber?: string;
  settlementBank?: string;
  splitType?: "percentage" | "flat";
  splitValue?: number;
}

export interface FlutterwaveResolvedBankAccount {
  accountName: string;
  accountNumber: string;
  bankCode: string;
}

export interface FlutterwaveBank {
  name: string;
  code: string;
}

function readConfig(): FlutterwaveConfig {
  const secretKey = Deno.env.get("FLUTTERWAVE_SECRET_KEY");
  const secretHash = Deno.env.get("FLUTTERWAVE_SECRET_HASH");
  if (!secretKey || !secretHash) {
    throw new Error(
      "Flutterwave requires FLUTTERWAVE_SECRET_KEY and FLUTTERWAVE_SECRET_HASH",
    );
  }
  return { secretKey, secretHash };
}

function asRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProviderProtocolError(`Flutterwave returned an invalid ${name}`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, name: string): string {
  if ((typeof value !== "string" && typeof value !== "number") || !String(value)) {
    throw new ProviderProtocolError(`Flutterwave response is missing ${name}`);
  }
  return String(value);
}

function validNairaAmount(amount: string): number {
  if (!/^(0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount)) {
    throw new Error("Flutterwave NGN checkout requires a positive amount with at most two decimals");
  }
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value <= 0) {
    if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
      throw new Error("Flutterwave amount must be a positive safe number");
    }
  }
  return value;
}

function parseMoneyAmount(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new ProviderProtocolError("Flutterwave response has an invalid amount");
  }
  const amount = String(value);
  if (!/^(0|[1-9]\d*)(?:\.\d+)?$/.test(amount)) {
    throw new ProviderProtocolError("Flutterwave response has an invalid amount");
  }
  return amount;
}

function parseExpiryDate(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value === "N/A") {
    throw new ProviderProtocolError("Flutterwave did not return a dynamic virtual account expiry");
  }
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? Date.parse(`${value.replace(" ", "T")}Z`)
    : Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new ProviderProtocolError("Flutterwave returned an invalid virtual account expiry");
  }
  return new Date(timestamp).toISOString();
}

function providerResponseDetail(data: Record<string, unknown>): {
  message: string;
  code?: string;
} {
  const message = [
    data.response_message,
    data.message,
    data.responseMessage,
    data.status,
  ].find((value): value is string => typeof value === "string" && value.trim().length > 0);
  const code = data.response_code ?? data.code;
  return {
    message: message?.trim() ?? "Flutterwave returned a failed payment instruction",
    ...(code == null ? {} : { code: String(code) }),
  };
}

function findStringByKeys(value: unknown, keys: string[]): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findStringByKeys(entry, keys);
      if (found) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  for (const nested of Object.values(record)) {
    const found = findStringByKeys(nested, keys);
    if (found) return found;
  }
  return undefined;
}

function findBankCode(value: unknown): string | undefined {
  return findStringByKeys(value, [
    "account_bank",
    "accountBank",
    "account_bank_code",
    "accountBankCode",
    "bank_code",
    "bankCode",
  ]);
}

function paymentTransactionName(value: unknown): string | undefined {
  return findStringByKeys(value, [
    "transaction_name",
    "transactionName",
    "narration",
  ]);
}

function extractPaymentAccountName(value: unknown): string | undefined {
  return findStringByKeys(value, [
    "account_name",
    "accountName",
    "account_holder_name",
    "account_holder",
    "beneficiary_name",
    "beneficiaryName",
  ]);
}

function findNestedBankName(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findNestedBankName(entry);
      if (found) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of ["bank", "bank_details", "bankDetails"]) {
    const nested = record[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const name = (nested as Record<string, unknown>).name ??
        (nested as Record<string, unknown>).bank_name ??
        (nested as Record<string, unknown>).bankName;
      if (typeof name === "string" && name.trim()) return name.trim();
    }
  }
  for (const nested of Object.values(record)) {
    const found = findNestedBankName(nested);
    if (found) return found;
  }
  return undefined;
}

function addDecimalAmounts(left: string, right: string): string {
  const parse = (value: string) => {
    const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
    if (!match) throw new ProviderProtocolError("Flutterwave returned an invalid settlement fee");
    return { whole: match[1], fraction: match[2] ?? "" };
  };
  const a = parse(left);
  const b = parse(right);
  const scale = Math.max(a.fraction.length, b.fraction.length);
  const factor = 10n ** BigInt(scale);
  const leftMinor = BigInt(a.whole) * factor +
    BigInt(a.fraction.padEnd(scale, "0") || "0");
  const rightMinor = BigInt(b.whole) * factor +
    BigInt(b.fraction.padEnd(scale, "0") || "0");
  const total = leftMinor + rightMinor;
  const whole = total / factor;
  const fraction = String(total % factor).padStart(scale, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function subtractDecimalAmounts(left: string, right: string): string {
  const parse = (value: string) => {
    const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
    if (!match) throw new ProviderProtocolError("Flutterwave returned an invalid settlement amount");
    return { whole: match[1], fraction: match[2] ?? "" };
  };
  const a = parse(left);
  const b = parse(right);
  const scale = Math.max(a.fraction.length, b.fraction.length);
  const factor = 10n ** BigInt(scale);
  const leftMinor = BigInt(a.whole) * factor + BigInt(a.fraction.padEnd(scale, "0") || "0");
  const rightMinor = BigInt(b.whole) * factor + BigInt(b.fraction.padEnd(scale, "0") || "0");
  const difference = leftMinor - rightMinor;
  if (difference < 0n) {
    throw new ProviderProtocolError("Flutterwave settlement deductions exceed the reported gross amount");
  }
  const whole = difference / factor;
  const fraction = String(difference % factor).padStart(scale, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function mapSettlementTransaction(
  raw: unknown,
  currency: string,
): ProviderSettlementTransaction {
  const transaction = asRecord(raw, "settlement transaction");
  const appFee = transaction.app_fee == null ? "0" : parseMoneyAmount(transaction.app_fee);
  const merchantFee = transaction.merchant_fee == null
    ? "0"
    : parseMoneyAmount(transaction.merchant_fee);
  const hasProviderFee = transaction.app_fee != null || transaction.merchant_fee != null;
  return {
    providerTransactionId: asString(transaction.id, "settlement transaction ID"),
    providerReference: typeof transaction.tx_ref === "string"
      ? transaction.tx_ref
      : null,
    grossAmount: {
      amount: parseMoneyAmount(transaction.charged_amount ?? transaction.gross_amount),
      currency: asString(transaction.currency ?? currency, "settlement transaction currency"),
    },
    providerFees: hasProviderFee
      ? { amount: addDecimalAmounts(appFee, merchantFee), currency }
      : null,
    merchantProceeds: transaction.settlement_amount == null
      ? null
      : { amount: parseMoneyAmount(transaction.settlement_amount), currency },
  };
}

async function apiRequest(
  path: string,
  secretKey: string,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await fetch(`https://api.flutterwave.com/v3${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new ProviderProtocolError("Flutterwave returned a non-JSON response");
  }
  const envelope = body && typeof body === "object"
    ? body as Record<string, unknown>
    : undefined;
  if (!response.ok || envelope?.status !== "success") {
    const providerData = envelope?.data && typeof envelope.data === "object"
      ? envelope.data as Record<string, unknown>
      : undefined;
    const providerCode = providerData?.code ?? envelope?.code;
    throw new ProviderRequestError(
      typeof envelope?.message === "string"
        ? envelope.message
        : `Flutterwave request failed with HTTP ${response.status}`,
      response.status,
      providerCode == null ? undefined : String(providerCode),
    );
  }
  return envelope;
}

function mapTransaction(raw: unknown): ProviderTransaction {
  const transaction = asRecord(raw, "transaction");
  const paymentType = typeof transaction.payment_type === "string"
    ? transaction.payment_type.toLowerCase()
    : "";
  return {
    providerTransactionId: asString(transaction.id, "transaction ID"),
    providerReference: typeof transaction.tx_ref === "string"
      ? transaction.tx_ref
      : null,
    merchantAccountId: transaction.account_id == null
      ? null
      : String(transaction.account_id),
    paymentMethod: paymentType === "nibss-qr" || paymentType === "qr"
      ? "NQR"
      : paymentType === "bank_transfer"
      ? "BANK_TRANSFER"
      : paymentType || null,
    status: typeof transaction.status === "string" ? transaction.status : null,
    amount: {
      amount: parseMoneyAmount(transaction.amount),
      currency: asString(transaction.currency, "currency"),
    },
    occurredAt: typeof transaction.created_at === "string"
      ? transaction.created_at
      : null,
  };
}

export class FlutterwaveAdapter implements PaymentProvider {
  readonly provider = "flutterwave";
  readonly idempotencyGuarantees = {
    createPaymentIntent: false,
    refund: false,
  } as const;
  readonly paymentCapabilities = {
    createPaymentIntent: true,
    generateQrPayload: true,
    verifyPayment: true,
    processWebhook: true,
    getTransaction: false,
    getSettlement: true,
    refund: false,
  } as const;
  private readonly config: FlutterwaveConfig;

  constructor(config: FlutterwaveConfig = readConfig()) {
    this.config = config;
  }

  async createPaymentIntent(
    request: PaymentIntentRequest,
  ): Promise<ProviderOperationResult<PaymentInstruction>> {
    if (request.expectedAmount.currency !== "NGN") {
      throw new Error("Flutterwave NQR and bank-transfer checkout are configured for NGN only");
    }
    if (!request.customerEmail) {
      throw new Error("A customer email is required for Flutterwave checkout");
    }
    const amount = validNairaAmount(request.expectedAmount.amount);
    const isNqr = request.paymentMethod === "NQR";
    const isBankTransfer = request.paymentMethod === "BANK_TRANSFER";
    if (!isNqr && !isBankTransfer) {
      throw new Error(`Flutterwave does not support checkout method ${request.paymentMethod}`);
    }
    const customerName = (request.customerName ?? "").trim().split(/\s+/);
    if (isBankTransfer && request.merchantSubaccountCode) {
      const response = await apiRequest("/charges?type=bank_transfer", this.config.secretKey, {
        method: "POST",
        body: JSON.stringify({
          tx_ref: request.idempotencyKey,
          amount,
          currency: "NGN",
          email: request.customerEmail,
          ...(customerName.length ? { fullname: customerName.join(" ") } : {}),
          ...(request.customerPhone ? { phone_number: request.customerPhone } : {}),
          narration: request.merchantName,
          bank_transfer_options: { expires: 3600 },
          subaccounts: [{ id: request.merchantSubaccountCode }],
        }),
      });
      const envelope = asRecord(response, "bank-transfer charge response");
      const authorization = asRecord(
        asRecord(envelope.meta, "bank-transfer charge metadata").authorization,
        "bank-transfer authorization",
      );
      const transferAmount = authorization.transfer_amount == null
        ? amount
        : parseMoneyAmount(authorization.transfer_amount);
      const accountName = findStringByKeys(authorization, [
        "account_name",
        "beneficiary_name",
        "beneficiary",
      ]) ?? request.merchantName;
      return {
        supported: true,
        value: {
          providerIntentId: asString(
            authorization.transfer_reference,
            "bank-transfer reference",
          ),
          providerReference: request.idempotencyKey,
          paymentAccountNumber: asString(
            authorization.transfer_account,
            "bank-transfer account number",
          ),
          paymentAccountName: accountName,
          ...(accountName ? { transactionName: accountName } : {}),
          bankName: asString(authorization.transfer_bank, "bank-transfer bank"),
          expiresAt: parseExpiryDate(authorization.account_expiration),
          amount: { amount: transferAmount, currency: "NGN" },
        },
      };
    }

    const response = await apiRequest(
      isNqr ? "/charges?type=qr" : "/virtual-account-numbers",
      this.config.secretKey,
      {
        method: "POST",
        body: JSON.stringify(isNqr
          ? {
            amount,
            email: request.customerEmail,
            currency: "NGN",
            tx_ref: request.idempotencyKey,
            is_nqr: 1,
            ...(request.customerPhone ? { phonenumber: request.customerPhone } : {}),
          }
          : {
            amount,
            email: request.customerEmail,
            tx_ref: request.idempotencyKey,
            ...(request.customerPhone ? { phonenumber: request.customerPhone } : {}),
            ...(customerName.length ? { firstname: customerName[0] } : {}),
            ...(customerName.length > 1
              ? { lastname: customerName.slice(1).join(" ") }
              : {}),
            narration: request.merchantName,
          }),
      },
    );
    const envelope = asRecord(response, "charge response");
    const data = asRecord(envelope.data, isNqr ? "NQR charge" : "dynamic virtual account");
    const authorization = isNqr
      ? asRecord(asRecord(envelope.meta, "charge metadata").authorization, "payment authorization")
      : null;
    if (isBankTransfer && data.response_code !== "02") {
      const detail = providerResponseDetail(data);
      throw new ProviderRequestError(
        `Flutterwave dynamic virtual account creation failed: ${detail.message}`,
        422,
        detail.code,
      );
    }
    if (isNqr && data.status !== "pending") {
      const detail = providerResponseDetail(data);
      throw new ProviderRequestError(
        `Flutterwave NQR initialization failed: ${detail.message}`,
        422,
        detail.code,
      );
    }
    const providerReference = isNqr
      ? asString(data.tx_ref, "transaction reference")
      : request.idempotencyKey;
    const qrImage = authorization?.qr_image;
    const transactionName = paymentTransactionName(data) ?? request.merchantName;
    const paymentAccountName = extractPaymentAccountName(data);
    const bankName = findStringByKeys(data, [
      "bank_name",
      "bankName",
      "account_bank_name",
      "accountBankName",
      "bankname",
    ]) ?? findNestedBankName(data);
    const bankCode = findBankCode(data);
    let resolvedProviderBankName = bankName;
    if (!resolvedProviderBankName && bankCode) {
      const banks = await this.listBanks("NG");
      resolvedProviderBankName = banks.find((bank) => bank.code === bankCode)?.name;
    }
    if (
      isNqr &&
      (typeof qrImage !== "string" || !/^data:image\/(?:jpeg|png);base64,/.test(qrImage))
    ) {
      throw new ProviderProtocolError("Flutterwave returned an invalid NQR QR image");
    }
    if (isBankTransfer) {
      asString(data.flw_ref, "virtual account reference");
      asString(data.account_number, "virtual account number");
      asString(data.bank_name, "virtual account bank name");
      parseExpiryDate(data.expiry_date);
    }
    return {
      supported: true,
      value: {
        providerIntentId: data.id == null
          ? isNqr
            ? providerReference
            : asString(data.flw_ref, "virtual account reference")
          : String(data.id),
        providerReference,
        ...(isNqr && data.account_id != null
          ? { merchantAccountId: String(data.account_id) }
          : {}),
        ...(typeof data.account_number === "string"
          ? { paymentAccountNumber: data.account_number }
          : {}),
        ...(paymentAccountName ? { paymentAccountName } : {}),
        ...(transactionName ? { transactionName } : {}),
        ...(resolvedProviderBankName ? { bankName: resolvedProviderBankName } : {}),
        ...(typeof qrImage === "string" ? { qrPayload: qrImage } : {}),
        ...(isBankTransfer ? { expiresAt: parseExpiryDate(data.expiry_date) } : {}),
        amount: request.expectedAmount,
      },
    };
  }

  async resolveBankAccount(
    accountNumber: string,
    bankCode: string,
  ): Promise<FlutterwaveResolvedBankAccount> {
    const response = await apiRequest("/accounts/resolve", this.config.secretKey, {
      method: "POST",
      body: JSON.stringify({
        account_number: accountNumber,
        account_bank: bankCode,
      }),
    });
    const data = asRecord(response, "account resolution");
    const resolved = asRecord(data.data ?? data, "resolved account");
    if (resolved.account_number && String(resolved.account_number) !== accountNumber) {
      throw new ProviderProtocolError("Flutterwave resolved a different settlement account number");
    }
    return {
      accountName: asString(resolved.account_name ?? resolved.accountName, "verified account name"),
      accountNumber: String(resolved.account_number ?? accountNumber),
      bankCode,
    };
  }

  async listBanks(countryCode = "NG"): Promise<FlutterwaveBank[]> {
    const response = await apiRequest(
      `/banks/${encodeURIComponent(countryCode)}`,
      this.config.secretKey,
      { method: "GET" },
    );
    const payload = asRecord(response, "bank list");
    if (!Array.isArray(payload.data)) {
      throw new ProviderProtocolError("Flutterwave returned an invalid bank list");
    }
    return payload.data.map((entry) => {
      const bank = asRecord(entry, "bank");
      return {
        name: asString(bank.name, "bank name"),
        code: asString(bank.code, "bank code"),
      };
    });
  }

  async createSubaccount(
    request: FlutterwaveSubaccountRequest,
  ): Promise<{ subaccountId: string; resourceId: string; businessName: string; splitValue: number }> {
    const response = await apiRequest("/subaccounts", this.config.secretKey, {
      method: "POST",
      body: JSON.stringify({
        account_bank: request.settlementBank,
        account_number: request.accountNumber,
        business_name: request.businessName,
        currency: request.currency ?? "NGN",
        country: request.country ?? "NG",
        split_type: request.splitType ?? "percentage",
        split_value: request.splitValue ?? 1.0,
        ...(request.businessEmail ? { business_email: request.businessEmail } : {}),
        ...(request.businessMobile ? { business_mobile: request.businessMobile } : {}),
      }),
    });
    const data = asRecord(response, "subaccount creation");
    const payload = asRecord(data.data ?? data, "subaccount payload");
    return {
      subaccountId: asString(payload.subaccount_id ?? payload.id, "subaccount ID"),
      resourceId: asString(payload.id ?? payload.subaccount_id, "subaccount resource ID"),
      businessName: asString(payload.business_name ?? request.businessName, "subaccount business name"),
      splitValue: typeof payload.split_value === "number"
        ? payload.split_value
        : (typeof payload.split_value === "string"
          ? Number(payload.split_value)
          : (request.splitValue ?? 1)),
    };
  }

  async updateSubaccount(
    resourceId: string,
    request: FlutterwaveSubaccountUpdate,
  ): Promise<{ subaccountId: string; businessName: string; splitValue: number }> {
    const response = await apiRequest(`/subaccounts/${encodeURIComponent(resourceId)}`, this.config.secretKey, {
      method: "PUT",
      body: JSON.stringify({
        business_name: request.businessName,
        split_type: request.splitType ?? "percentage",
        split_value: request.splitValue ?? 0.01,
        ...(request.settlementBank ? { account_bank: request.settlementBank } : {}),
        ...(request.accountNumber ? { account_number: request.accountNumber } : {}),
        ...(request.businessEmail ? { business_email: request.businessEmail } : {}),
      }),
    });
    const data = asRecord(response, "subaccount update");
    const payload = asRecord(data.data ?? data, "updated subaccount payload");
    return {
      subaccountId: asString(payload.subaccount_id ?? payload.id, "subaccount ID"),
      businessName: asString(payload.business_name ?? request.businessName ?? "Stallo Merchant", "subaccount business name"),
      splitValue: typeof payload.split_value === "number"
        ? payload.split_value
        : Number(payload.split_value ?? request.splitValue ?? 0.01),
    };
  }

  async resolveSubaccountResourceId(identifier: string): Promise<string> {
    if (/^\d+$/.test(identifier)) return identifier;
    const response = await apiRequest("/subaccounts?per_page=100&page=1", this.config.secretKey, {
      method: "GET",
    });
    const envelope = asRecord(response, "subaccount list");
    if (!Array.isArray(envelope.data)) {
      throw new ProviderProtocolError("Flutterwave returned an invalid subaccount list");
    }
    const match = envelope.data
      .map((entry) => asRecord(entry, "subaccount"))
      .find((entry) =>
        String(entry.subaccount_id ?? "") === identifier ||
        String(entry.id ?? "") === identifier);
    if (!match) {
      throw new ProviderRequestError("Flutterwave merchant not found", 404);
    }
    return asString(match.id, "subaccount resource ID");
  }

  async deleteSubaccount(resourceId: string): Promise<void> {
    await apiRequest(`/subaccounts/${encodeURIComponent(resourceId)}`, this.config.secretKey, {
      method: "DELETE",
    });
  }

  async generateQrPayload(
    intent: PaymentInstruction,
  ): Promise<ProviderOperationResult<{ payload: string; format: string }>> {
    if (!intent.qrPayload) {
      return unsupported(this.provider, "generateQrPayload", "This payment instruction has no QR image.");
    }
    return {
      supported: true,
      value: { payload: intent.qrPayload, format: "data-url" },
    };
  }

  async verifyPayment(
    intent: PaymentInstruction,
    providerTransactionId?: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    return this.verifyTransaction(providerTransactionId ?? intent.providerIntentId, intent.providerReference);
  }

  async verifyTransaction(
    transactionId: string,
    _providerReference: string | null,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    const response = await apiRequest(
      `/transactions/${encodeURIComponent(transactionId)}/verify`,
      this.config.secretKey,
    );
    return {
      supported: true,
      value: mapTransaction(asRecord(response, "verification response").data),
    };
  }

  async findSuccessfulTransactionByReference(
    providerReference: string,
  ): Promise<string | null> {
    const query = new URLSearchParams({ tx_ref: providerReference });
    const response = await apiRequest(
      `/transactions?${query}`,
      this.config.secretKey,
      { method: "GET" },
    );
    const envelope = asRecord(response, "transaction list response");
    if (!Array.isArray(envelope.data)) {
      throw new ProviderProtocolError("Flutterwave returned an invalid transaction list");
    }
    const matches = envelope.data
      .map((raw) => asRecord(raw, "listed transaction"))
      .filter((transaction) =>
        transaction.tx_ref === providerReference &&
        typeof transaction.status === "string" &&
        transaction.status.toLowerCase() === "successful"
      );
    if (matches.length > 1) {
      throw new ProviderProtocolError(
        "Flutterwave returned multiple successful transactions for one payment reference",
      );
    }
    return matches.length === 1
      ? asString(matches[0].id, "transaction ID")
      : null;
  }

  async processWebhook(
    rawBody: string,
    signature: string | null,
  ): Promise<ProviderOperationResult<ProviderEvent>> {
    if (!signature || signature !== this.config.secretHash) {
      throw new ProviderAuthenticationError("Flutterwave webhook signature is invalid");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new ProviderProtocolError("Flutterwave webhook is not valid JSON");
    }
    const envelope = asRecord(parsed, "webhook");
    if (envelope.event !== "charge.completed") {
      return unsupported(
        this.provider,
        "processWebhook",
        `Unsupported Flutterwave event: ${String(envelope.event)}`,
      );
    }
    const data = asRecord(envelope.data, "webhook transaction");
    const transaction = mapTransaction(data);
    const event: ProviderEvent = {
      providerEventId: `${transaction.providerTransactionId}:${transaction.status ?? "unknown"}`,
      eventType: "charge.completed",
      paymentIntentReference: transaction.providerReference,
      transaction,
      receivedAt: new Date().toISOString(),
    };
    return { supported: true, value: event };
  }

  getTransaction(
    transactionId: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    return this.verifyTransaction(transactionId, null);
  }

  getSettlement(
    settlementId: string,
  ): Promise<ProviderOperationResult<ProviderSettlement>> {
    return this.fetchSettlement(settlementId);
  }

  async listSettlements(
    subaccountId: string,
    page = 1,
    from?: string,
    to?: string,
  ): Promise<{ settlements: ProviderSettlement[]; totalPages: number }> {
    const query = new URLSearchParams({ page: String(page), subaccount_id: subaccountId });
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    const response = await apiRequest(`/settlements?${query}`, this.config.secretKey, { method: "GET" });
    const envelope = asRecord(response, "settlement list response");
    if (!Array.isArray(envelope.data)) {
      throw new ProviderProtocolError("Flutterwave returned an invalid settlement list");
    }
    const meta = envelope.meta == null ? {} : asRecord(envelope.meta, "settlement list metadata");
    const pageInfo = meta.page_info == null ? {} : asRecord(meta.page_info, "settlement page info");
    const totalPages = Number(pageInfo.total_pages ?? page);
    const settlements = envelope.data.map((raw) => {
      const settlement = asRecord(raw, "settlement");
      const currency = asString(settlement.currency, "settlement currency");
      const grossAmount = parseMoneyAmount(settlement.gross_amount);
      const netAmount = parseMoneyAmount(settlement.net_amount);
      const status = asString(settlement.status, "settlement status");
      const transactions = Array.isArray(settlement.transactions)
        ? settlement.transactions.map((transaction) => mapSettlementTransaction(transaction, currency))
        : [];
      const platformFees = transactions.reduce((sum, transaction) => {
        if (!transaction.merchantProceeds) return sum;
        const transactionDeductions = subtractDecimalAmounts(
          transaction.grossAmount.amount,
          transaction.merchantProceeds.amount,
        );
        const transactionProviderFees = transaction.providerFees?.amount ?? "0";
        const transactionPlatformFee = subtractDecimalAmounts(transactionDeductions, transactionProviderFees);
        return addDecimalAmounts(sum, transactionPlatformFee);
      }, "0");
      const totalDeductions = subtractDecimalAmounts(grossAmount, netAmount);
      const providerFees = subtractDecimalAmounts(totalDeductions, platformFees);
      const settledAt = typeof settlement.processed_date === "string"
        ? settlement.processed_date
        : (["completed", "successful", "settled"].includes(status.toLowerCase()) &&
            typeof settlement.transaction_date === "string"
          ? settlement.transaction_date
          : null);
      return {
        providerSettlementId: asString(settlement.id, "settlement ID"),
        status,
        amount: { amount: netAmount, currency },
        settledAt,
        grossAmount: { amount: grossAmount, currency },
        providerFees: { amount: providerFees, currency },
        platformFees: { amount: platformFees, currency },
        transactions,
      };
    });
    return {
      settlements,
      totalPages: Number.isSafeInteger(totalPages) && totalPages >= page ? totalPages : page,
    };
  }

  private async fetchSettlement(
    settlementId: string,
  ): Promise<ProviderOperationResult<ProviderSettlement>> {
    const response = await apiRequest(
      `/settlements/${encodeURIComponent(settlementId)}`,
      this.config.secretKey,
    );
    const settlement = asRecord(
      asRecord(response, "settlement response").data,
      "settlement",
    );
    const currency = asString(settlement.currency, "settlement currency");
    const appFee = settlement.app_fee == null ? "0" : parseMoneyAmount(settlement.app_fee);
    const merchantFee = settlement.merchant_fee == null
      ? "0"
      : parseMoneyAmount(settlement.merchant_fee);
    const transactions = Array.isArray(settlement.transactions)
      ? settlement.transactions.map((transaction) =>
        mapSettlementTransaction(transaction, currency)
      )
      : undefined;

    return {
      supported: true,
      value: {
        providerSettlementId: asString(settlement.id, "settlement ID"),
        status: asString(settlement.status, "settlement status"),
        amount: {
          amount: parseMoneyAmount(settlement.net_amount),
          currency,
        },
        settledAt: typeof settlement.processed_date === "string"
          ? settlement.processed_date
          : null,
        grossAmount: {
          amount: parseMoneyAmount(settlement.gross_amount),
          currency,
        },
        providerFees: {
          amount: addDecimalAmounts(appFee, merchantFee),
          currency,
        },
        ...(transactions ? { transactions } : {}),
      },
    };
  }

  refund(
    _transactionId: string,
    _amount: { amount: string; currency: string },
    _idempotencyKey: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>> {
    return Promise.resolve(unsupported(this.provider, "refund", "Refunds are not enabled in Phase 3."));
  }
}
