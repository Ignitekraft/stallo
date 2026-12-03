import type {
  ProviderEvent,
  ProviderMoney,
  ProviderOperationResult,
  ProviderSettlement,
  ProviderTransaction,
} from "./types.ts";

export interface MerchantAccountRequest {
  organizationId: string;
  currency: string;
}

export interface ProviderAccount {
  providerAccountId: string;
  accountType: string;
  accountNumberMasked: string | null;
  currency: string;
  providerStatus: string | null;
}

export interface WalletTransactionQuery {
  accountId: string;
  currency: string;
  from: string;
  to: string;
  page?: number;
  pageSize?: number;
}

export interface PayoutRequest {
  sourceAccountNumber: string;
  sourceAccountName: string;
  destinationBankCode: string;
  destinationAccountNumber: string;
  destinationAccountName: string;
  amount: string;
  currency: string;
  currencyId: string;
  remarks: string;
  customerTransactionReference: string;
  stagingStatus?: "success" | "failed";
}

export interface WalletBankingProvider {
  readonly provider: string;
  readonly idempotencyGuarantees: {
    initiatePayout: boolean;
    collectPlatformFee: boolean;
  };
  readonly walletCapabilities: {
    requestMerchantAccount: boolean;
    getAccountStatus: boolean;
    getBalance: boolean;
    getTransactionHistory: boolean;
    initiatePayout: boolean;
    verifyTransaction: boolean;
    processProviderEvent: boolean;
    getSettlement: boolean;
    collectPlatformFee: boolean;
  };
  requestMerchantAccount(
    request: MerchantAccountRequest,
  ): Promise<ProviderOperationResult<ProviderAccount>>;
  getAccountStatus(
    accountId: string,
  ): Promise<ProviderOperationResult<ProviderAccount>>;
  getBalance(
    accountId: string,
    currency: string,
  ): Promise<ProviderOperationResult<{
    available: ProviderMoney;
    ledger: ProviderMoney;
  }>>;
  getTransactionHistory(
    query: WalletTransactionQuery,
  ): Promise<ProviderOperationResult<ProviderTransaction[]>>;
  initiatePayout(
    request: PayoutRequest,
  ): Promise<ProviderOperationResult<{ providerTransactionId: string }>>;
  verifyTransaction(
    transactionId: string,
  ): Promise<ProviderOperationResult<ProviderTransaction>>;
  processProviderEvent(
    rawBody: string,
    signature: string | null,
  ): Promise<ProviderOperationResult<ProviderEvent>>;
  getSettlement(
    settlementId: string,
  ): Promise<ProviderOperationResult<ProviderSettlement>>;
  collectPlatformFee(
    transactionId: string,
    fee: ProviderMoney,
  ): Promise<ProviderOperationResult<{ providerFeeReference: string }>>;
}
