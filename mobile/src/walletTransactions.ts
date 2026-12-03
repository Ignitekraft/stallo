import type { TransactionReceipt, TransactionReceiptStatus } from './TransactionSuccessModal';

export type WalletTransaction = {
  id: string;
  client_reference: string;
  entry_type: string;
  service: string | null;
  direction: 'CREDIT' | 'DEBIT';
  status: string;
  amount_kobo: number | string;
  balance_after_kobo?: number | string | null;
  provider_reference?: string | null;
  payment_method?: string | null;
  recipient?: Record<string, unknown> | null;
  created_at: string;
  completed_at?: string | null;
};

const serviceLabels: Record<string, string> = {
  AIRTIME: 'Airtime',
  DATA: 'Data',
  CABLE_TV: 'Cable TV',
  ELECTRICITY: 'Electricity',
};

function formatMoney(kobo: number | string) {
  return `₦${(Number(kobo || 0) / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function recipientValue(recipient: Record<string, unknown> | null | undefined) {
  for (const key of ['phone', 'smartcard', 'meterNumber', 'accountNumber']) {
    const value = recipient?.[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function receiptStatus(status: string): TransactionReceiptStatus {
  if (status === 'SUCCEEDED' || status === 'FAILED' || status === 'PENDING') return status;
  return 'PROCESSING';
}

export function walletTransactionTitle(transaction: WalletTransaction) {
  if (transaction.entry_type === 'TOP_UP') return 'Wallet top-up';
  if (transaction.entry_type === 'REVERSAL') return 'Purchase reversal';
  return serviceLabels[transaction.service ?? ''] ?? 'Wallet purchase';
}

export function walletTransactionReceipt(
  transaction: WalletTransaction,
  businessName: string,
): TransactionReceipt {
  const productId = transaction.recipient?.product_id;
  return {
    businessName,
    title: walletTransactionTitle(transaction),
    amount: formatMoney(transaction.amount_kobo),
    reference: transaction.client_reference,
    date: new Date(transaction.created_at).toLocaleString(),
    status: receiptStatus(transaction.status),
    recipient: recipientValue(transaction.recipient),
    network: typeof transaction.recipient?.network === 'string' ? transaction.recipient.network : undefined,
    details: typeof productId === 'string' ? `Plan ID: ${productId}` : undefined,
    paymentMethod: transaction.payment_method ?? undefined,
  };
}
