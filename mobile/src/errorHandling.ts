function messageFrom(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return '';
}

export function friendlyErrorMessage(error: unknown, fallback: string): string {
  const message = messageFrom(error);

  if (/network request failed|failed to fetch|fetch failed|network error|offline|internet|connection (?:lost|failed|reset)|unable to connect/i.test(message)) {
    return 'Connection was lost. Check your internet, then refresh to confirm the latest status before retrying.';
  }
  if (/timed? ?out|timeout/i.test(message)) {
    return 'That took longer than expected. Please try again.';
  }
  if (/invalid login credentials|invalid credentials/i.test(message)) {
    return 'That email and password don’t match. Check them and try again.';
  }
  if (/email not confirmed|email_not_confirmed/i.test(message)) {
    return 'Please verify your email address before signing in.';
  }
  if (/VTU_PERK_REQUIRES_ACTIVE_SUBSCRIPTION/i.test(message)) {
    return 'Zero-markup VTU purchases require an active subscription. Choose a plan in More > Subscription.';
  }
  if (/SUBSCRIPTION_REQUIRED/i.test(message)) {
    return 'An active subscription is required to add inventory items or branches. Choose a plan in More > Subscription.';
  }
  const inventoryLimit = message.match(/INVENTORY_LIMIT_REACHED:?\s*(\d+)?/i);
  if (inventoryLimit) {
    return inventoryLimit[1]
      ? `Your plan allows up to ${inventoryLimit[1]} inventory items. Upgrade your subscription to add more.`
      : 'Your plan’s inventory limit has been reached. Upgrade your subscription to add more.';
  }
  const branchLimit = message.match(/BRANCH_LIMIT_REACHED:?\s*(\d+)?/i);
  if (branchLimit) {
    return branchLimit[1]
      ? `Your plan allows up to ${branchLimit[1]} branches. Upgrade your subscription to add more.`
      : 'Your plan’s branch limit has been reached. Upgrade your subscription to add more.';
  }
  if (/subscription_already_active/i.test(message)) {
    return 'Your subscription is already active. Refresh this screen to see your current plan.';
  }
  if (/pending_subscription_checkout_exists|checkout_initialization_in_progress/i.test(message)) {
    return 'A subscription checkout is already in progress. Complete it or close checkout and refresh before starting another payment.';
  }
  if (/permission denied|not authorized|insufficient privilege/i.test(message)) {
    return 'You don’t have permission to do that. Contact your workspace administrator.';
  }
  return fallback;
}
