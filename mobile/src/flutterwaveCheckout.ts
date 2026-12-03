import * as WebBrowser from 'expo-web-browser';

export const SUBSCRIPTION_CHECKOUT_RETURN_URL = 'stallo:///subscription';
export const WALLET_CHECKOUT_RETURN_URL = 'stallo:///(tabs)/wallet';

export function openFlutterwaveCheckout(value: string, returnUrl: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'checkout.flutterwave.com' ||
    !url.pathname.startsWith('/v3/hosted/pay/')
  ) {
    throw new Error('The payment provider returned an invalid checkout link.');
  }
  return WebBrowser.openAuthSessionAsync(url.toString(), returnUrl);
}
