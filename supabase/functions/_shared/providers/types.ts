export type ProviderOperationResult<T> =
  | { supported: true; value: T }
  | {
      supported: false;
      provider: string;
      operation: string;
      reason: string;
    };

export interface ProviderMoney {
  amount: string;
  currency: string;
}

export interface ProviderTransaction {
  providerTransactionId: string;
  providerReference: string | null;
  merchantAccountId?: string | null;
  paymentMethod?: string | null;
  status: string | null;
  amount: ProviderMoney | null;
  occurredAt: string | null;
}

export interface ProviderSettlement {
  providerSettlementId: string;
  status: string;
  amount: ProviderMoney;
  settledAt: string | null;
  grossAmount?: ProviderMoney;
  providerFees?: ProviderMoney;
  platformFees?: ProviderMoney;
  transactions?: ProviderSettlementTransaction[];
}

export interface ProviderSettlementTransaction {
  providerTransactionId: string;
  providerReference: string | null;
  grossAmount: ProviderMoney;
  providerFees: ProviderMoney | null;
  merchantProceeds: ProviderMoney | null;
}

export interface ProviderEvent {
  providerEventId: string;
  eventType: string;
  paymentIntentReference: string | null;
  transaction: ProviderTransaction;
  receivedAt: string;
}

export function unsupported<T>(
  provider: string,
  operation: string,
  reason: string,
): ProviderOperationResult<T> {
  return { supported: false, provider, operation, reason };
}

export class ProviderRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly providerCode?: string,
  ) {
    super(message);
    this.name = "ProviderRequestError";
  }
}

export class ProviderProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderProtocolError";
  }
}

export class ProviderAuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAuthenticationError";
  }
}
