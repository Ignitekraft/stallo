import { EmbedlyAdapter } from "./embedly.ts";
import { FlutterwaveAdapter } from "./flutterwave.ts";
import type { PaymentProvider } from "./payment-provider.ts";
import type { WalletBankingProvider } from "./wallet-provider.ts";

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string, capability: string) {
    super(`No ${capability} adapter is configured for provider "${provider}"`);
    this.name = "ProviderNotConfiguredError";
  }
}

export function getPaymentProvider(provider: string): PaymentProvider {
  switch (provider.toLowerCase()) {
    case "embedly":
      return new EmbedlyAdapter();
    case "flutterwave":
      return new FlutterwaveAdapter();
    default:
      throw new ProviderNotConfiguredError(provider, "payment");
  }
}

export function getWalletBankingProvider(provider: string): WalletBankingProvider {
  switch (provider.toLowerCase()) {
    case "embedly":
      return new EmbedlyAdapter();
    default:
      throw new ProviderNotConfiguredError(provider, "wallet/banking");
  }
}
