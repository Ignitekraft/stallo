import type {
  ProviderEvent,
  ProviderMoney,
  ProviderOperationResult,
  ProviderSettlement,
  ProviderTransaction,
} from "./types.ts";

export interface PaymentIntentRequest {
  organizationId: string;
  orderId: string;
  expectedAmount: ProviderMoney;
  idempotencyKey: string;
  paymentMethod: string;
  expiresAt?: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  merchantName?: string;
  platformFee?: ProviderMoney;
  merchantSubaccountCode?: string;
  providerFeeBearer?: "account" | "subaccount";
  subaccountChargeAmount?: ProviderMoney;
  subaccountChargeType?: "flat_subaccount";
}

export interface PaymentInstruction {
  providerIntentId: string;
  providerReference: string;
  merchantAccountId?: string;
  paymentAccountNumber?: string;
  paymentAccountName?: string;
  transactionName?: string;
  bankName?: string;
  checkoutUrl?: string;
  qrPayload?: string;
  expiresAt?: string;
  amount: ProviderMoney;
}

export interface PaymentProvider {
  readonly provider: string;
  readonly idempotencyGuarantees: {
    createPaymentIntent: boolean;
    refund: boolean;
  };
  readonly paymentCapabilities: {
    createPaymentIntent: boolean;
    generateQrPayload: boolean;
    verifyPayment: boolean;
    processWebhook: boolean;
    getTransaction: boolean;
    getSettlement: boolean;
    refund: boolean;
  };
  createPaymentIntent(
    request: PaymentIntentRequest,
  ): Promise<ProviderOperationResult<PaymentInstruction>>;
  generateQrPayload(
    intent: PaymentInstruction,
  ): Promise<ProviderOperationResult<{ payload: string; format: string }>>;
  verifyPayment(
    intent: PaymentInstruction,
    providerTransactionId?: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>>;
  verifyTransaction(
    transactionId: string,
    providerReference: string | null,
  ): Promise<ProviderOperationResult<ProviderTransaction>>;
  processWebhook(
    rawBody: string,
    signature: string | null,
  ): Promise<ProviderOperationResult<ProviderEvent>>;
  getTransaction(
    transactionId: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>>;
  getSettlement(
    settlementId: string,
  ): Promise<ProviderOperationResult<ProviderSettlement>>;
  refund(
    transactionId: string,
    amount: ProviderMoney,
    idempotencyKey: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>>;
}
