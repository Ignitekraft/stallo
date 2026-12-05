import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppBackButton, AppIcon } from '../src/AppIcon';
import { AppText as Text } from '../src/Typography';
import { colors, useIconTileColors } from '../src/theme';
import { useAuth } from '../src/auth';
import { getNativeWorkspace } from '../src/workspace';
import { supabase } from '../src/supabase';
import { friendlyErrorMessage } from '../src/errorHandling';
import { openFlutterwaveCheckout, SUBSCRIPTION_CHECKOUT_RETURN_URL } from '../src/flutterwaveCheckout';

type Tier = {
  code: string;
  name: string;
  price_ngn: number | string;
  max_inventory_items: number | null;
  max_branches: number;
  vtu_zero_markup: boolean;
};

type Subscription = {
  id: string;
  tier_code: string;
  status: string;
  tx_ref: string | null;
  checkout_url: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  created_at: string;
};

type SubscriptionOverview = {
  tiers: Tier[];
  current_subscription: Subscription | null;
  latest_subscription: Subscription | null;
};

async function subscriptionRequest<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('subscription', { body });
  if (error) {
    if (error.context instanceof Response) {
      const detail = await error.context.clone().json().catch(() => null) as { error?: string } | null;
      throw new Error(detail?.error || `Subscription request failed (${error.context.status})`);
    }
    throw error;
  }
  return data as T;
}

function formatPrice(value: number | string) {
  return `₦${Number(value).toLocaleString('en-NG')}`;
}

function createIdempotencyKey() {
  const randomPart = Math.random().toString(36).slice(2, 14).padEnd(12, '0');
  return `subscription_${Date.now()}_${randomPart}`;
}

function formatDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function SubscriptionScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ tx_ref?: string; transaction_id?: string }>();
  const txRef = typeof params.tx_ref === 'string' ? params.tx_ref : '';
  const transactionId = typeof params.transaction_id === 'string' ? params.transaction_id : '';
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [overview, setOverview] = useState<SubscriptionOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyTier, setBusyTier] = useState<string | null>(null);
  const [returnMessage, setReturnMessage] = useState<string | null>(null);

  const loadOverview = useCallback(async (showLoading = false) => {
    if (!user?.id) return;
    if (showLoading) setRefreshing(true);
    else setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      if (!workspace.organizationId) throw new Error('No business workspace is available for this account.');
      setOrganizationId(workspace.organizationId);
      setRole(workspace.role);
      const data = await subscriptionRequest<SubscriptionOverview>({
        action: 'overview',
        organization_id: workspace.organizationId,
      });
      setOverview(data);
    } catch (error) {
      console.error('Could not load subscription details:', error);
      Alert.alert('Subscription unavailable', friendlyErrorMessage(error, 'We couldn’t load your plans. Please try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useFocusEffect(useCallback(() => {
    void loadOverview();
  }, [loadOverview]));

  useEffect(() => {
    if (!organizationId || !txRef) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    let attempts = 0;

    if (!transactionId) {
      void (async () => {
        try {
          const result = await subscriptionRequest<{ status: string }>({
            action: 'cancel',
            organization_id: organizationId,
            tx_ref: txRef,
          });
          if (!active) return;
          setReturnMessage(result.status === 'active'
            ? 'Your subscription is active. Limits and benefits are now available.'
            : 'Checkout was canceled. No subscription payment is pending; you can choose a plan again.');
          await loadOverview(true);
        } catch (error) {
          console.error('Could not cancel incomplete subscription checkout:', error);
          if (active) {
            setReturnMessage('We could not update this payment status. Refresh this screen before starting another payment.');
          }
        }
      })();
      return () => {
        active = false;
      };
    }

    const checkPayment = async () => {
      try {
        const result = await subscriptionRequest<{
          subscription: Subscription;
          verification_result: string | null;
        }>({
          action: 'status',
          organization_id: organizationId,
          tx_ref: txRef,
          ...(transactionId ? { transaction_id: transactionId } : {}),
        });
        if (!active) return;
        if (result.subscription.status === 'active') {
          setReturnMessage('Your subscription is active. Limits and benefits are now available.');
          await loadOverview(true);
          return;
        }
        if (['amount_mismatch', 'verification_failed'].includes(result.verification_result ?? '')) {
          setReturnMessage('We could not verify the payment details. Contact Stallo support before trying another payment.');
          return;
        } else if (result.subscription.status === 'cancelled') {
          setReturnMessage('Checkout was canceled. No subscription payment is pending; you can choose a plan again.');
          return;
        } else {
          setReturnMessage('Payment is being confirmed. You can refresh this screen shortly.');
        }
      } catch (error) {
        console.error('Could not verify subscription return:', error);
        if (active) setReturnMessage('We could not confirm the payment yet. Refresh to check again.');
      }

      attempts += 1;
      if (active && transactionId && attempts < 8) {
        timeout = setTimeout(() => void checkPayment(), 3000);
      }
    };

    void checkPayment();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [organizationId, txRef, transactionId, loadOverview]);

  const startCheckout = async (tier: Tier) => {
    if (!organizationId || busyTier) return;
    setBusyTier(tier.code);
    try {
      const result = await subscriptionRequest<{ tx_ref: string; checkout_url: string }>({
        action: 'checkout',
        organization_id: organizationId,
        tier_code: tier.code,
        idempotency_key: createIdempotencyKey(),
      });
      await continueSubscriptionCheckout(result.checkout_url, result.tx_ref);
    } catch (error) {
      console.error('Could not start subscription checkout:', error);
      Alert.alert(
        'Could not start payment',
        friendlyErrorMessage(error, 'We couldn’t open secure checkout. Please try again.'),
      );
      await loadOverview(true);
    } finally {
      setBusyTier(null);
    }
  };

  const cancelIncompleteCheckout = async (checkoutRef: string) => {
    try {
      const result = await subscriptionRequest<{ status: string }>({
        action: 'cancel',
        organization_id: organizationId,
        tx_ref: checkoutRef,
      });
      setReturnMessage(result.status === 'active'
        ? 'Your subscription is active. Limits and benefits are now available.'
        : 'Checkout was canceled. No subscription payment is pending; you can choose a plan again.');
    } catch (error) {
      console.error('Could not cancel incomplete subscription checkout:', error);
      Alert.alert(
        'Could not update payment status',
        friendlyErrorMessage(error, 'Refresh this screen to confirm the payment status before trying again.'),
      );
    } finally {
      await loadOverview(true);
    }
  };

  const continueSubscriptionCheckout = async (checkoutUrl: string, checkoutRef?: string) => {
    let result: Awaited<ReturnType<typeof openFlutterwaveCheckout>>;
    try {
      result = await openFlutterwaveCheckout(checkoutUrl, SUBSCRIPTION_CHECKOUT_RETURN_URL);
    } catch (error) {
      if (checkoutRef && organizationId) {
        try {
          await subscriptionRequest({
            action: 'cancel',
            organization_id: organizationId,
            tx_ref: checkoutRef,
          });
        } catch (cancelError) {
          console.error('Could not cancel subscription checkout after opening failed:', cancelError);
        }
      }
      throw error;
    }
    if (result.type !== 'success') {
      if (checkoutRef) await cancelIncompleteCheckout(checkoutRef);
      return;
    }

    const callback = new URL(result.url);
    const returnedTxRef = callback.searchParams.get('tx_ref');
    const returnedTransactionId = callback.searchParams.get('transaction_id');
    if (!returnedTxRef || !/^(?:tapkobo|stallo)_tier_[1-3]_[A-Za-z0-9_-]{16,120}$/.test(returnedTxRef)) return;
    if (!returnedTransactionId || !/^\d+$/.test(returnedTransactionId)) {
      await cancelIncompleteCheckout(returnedTxRef);
      return;
    }
    router.replace({
      pathname: '/subscription',
      params: {
        tx_ref: returnedTxRef,
        transaction_id: returnedTransactionId,
      },
    });
  };

  const current = overview?.current_subscription ?? null;
  const latest = overview?.latest_subscription ?? null;
  const canManage = role === 'owner' || role === 'manager';
  const pendingSubscription = latest?.status === 'pending';
  const pendingCheckout = pendingSubscription && Boolean(latest.checkout_url);

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton
          accessibilityLabel="Go back"
          onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')}
          style={styles.back}
        />
        <Text style={styles.headerTitle}>Subscription</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh subscription"
          disabled={refreshing || loading}
          onPress={() => void loadOverview(true)}
          style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}
        >
          {refreshing
            ? <ActivityIndicator size="small" color={iconTileColors.foreground(colors.primaryForeground)} />
            : <Ionicons name="refresh-outline" size={20} color={iconTileColors.foreground(colors.primaryForeground)} />}
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.intro}>
          <Text style={styles.title}>Plans for your next stage</Text>
          <Text style={styles.subtitle}>Choose a plan that fits your inventory and branches.</Text>
        </View>

        {returnMessage && (
          <View style={[styles.notice, returnMessage.startsWith('Your subscription') ? styles.successNotice : styles.pendingNotice]}>
            <Ionicons
              name={returnMessage.startsWith('Your subscription') ? 'checkmark-circle' : 'time-outline'}
              size={20}
              color={returnMessage.startsWith('Your subscription') ? colors.success : colors.warning}
            />
            <Text style={styles.noticeText}>{returnMessage}</Text>
          </View>
        )}

        {current && (
          <View style={styles.currentCard}>
            <View style={styles.currentHeading}>
              <View style={styles.currentIcon}><Ionicons name="checkmark-circle" size={21} color={colors.success} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.currentLabel}>Your current plan</Text>
                <Text style={styles.currentName}>{overview?.tiers.find((tier) => tier.code === current.tier_code)?.name ?? current.tier_code}</Text>
              </View>
              <View style={styles.activeBadge}><Text style={styles.activeBadgeText}>Active</Text></View>
            </View>
            <Text style={styles.currentMeta}>
              Access through {formatDate(current.current_period_end) ?? 'the end of your billing period'}.
            </Text>
            <Text style={styles.planChangeNote}>You can choose a different plan after this period ends.</Text>
          </View>
        )}

        {pendingSubscription && !current && (
          <View style={[styles.notice, styles.pendingNotice]}>
            <Ionicons name="time-outline" size={20} color={colors.warning} />
            <View style={{ flex: 1 }}>
              <Text style={styles.noticeText}>
                A payment for {overview?.tiers.find((tier) => tier.code === latest.tier_code)?.name ?? latest.tier_code} is awaiting confirmation.
                If checkout was closed, the attempt will be canceled when you return here. Refresh if it remains after 30 minutes.
              </Text>
            </View>
          </View>
        )}

        {loading && !overview ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.primaryForeground} />
            <Text style={styles.loadingText}>Loading plans…</Text>
          </View>
        ) : (
          <View style={styles.tiers}>
            {overview?.tiers.map((tier) => {
              const isCurrent = current?.tier_code === tier.code;
              const isBusy = busyTier === tier.code;
              const unavailable = !canManage || Boolean(current) || pendingSubscription || isCurrent;
              const disabled = unavailable || Boolean(busyTier);
              return (
                <View key={tier.code} style={[styles.tierCard, isCurrent && styles.currentTierCard]}>
                  <View style={styles.tierHeading}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.tierName}>{tier.name}</Text>
                      <Text style={styles.price}>{formatPrice(tier.price_ngn)}<Text style={styles.perMonth}> / month</Text></Text>
                    </View>
                    {isCurrent && <View style={styles.activeBadge}><Text style={styles.activeBadgeText}>Current</Text></View>}
                  </View>
                  <View style={styles.divider} />
                  <View style={styles.feature}>
                    <Ionicons name="cube-outline" size={17} color={colors.primaryForeground} />
                    <Text style={styles.featureText}>
                      {tier.max_inventory_items === null
                        ? 'Unlimited inventory items'
                        : `${tier.max_inventory_items.toLocaleString()} inventory items`}
                    </Text>
                  </View>
                  <View style={styles.feature}>
                    <Ionicons name="git-branch-outline" size={17} color={colors.primaryForeground} />
                    <Text style={styles.featureText}>
                      {tier.max_branches} {tier.max_branches === 1 ? 'branch' : 'branches'}
                    </Text>
                  </View>
                  {tier.vtu_zero_markup && (
                    <View style={styles.feature}>
                      <Ionicons name="flash-outline" size={17} color={colors.primaryForeground} />
                      <Text style={styles.featureText}>Zero-markup VTU purchases</Text>
                    </View>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled, busy: isBusy }}
                    disabled={disabled}
                    onPress={() => void startCheckout(tier)}
                    style={[styles.chooseButton, unavailable && styles.disabledButton, isCurrent && styles.currentButton]}
                  >
                    {isBusy
                      ? <ActivityIndicator color={colors.onPrimary} />
                      : <Text style={styles.chooseText}>
                        {isCurrent ? 'Current plan' : !canManage ? 'Owner or manager only' : current ? 'Available after renewal' : pendingCheckout ? 'Payment in progress' : 'Choose this plan'}
                      </Text>}
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}

        {!canManage && !loading && (
          <Text style={styles.footerNote}>Only a workspace owner or manager can start or change a subscription.</Text>
        )}
        <Text style={styles.footerNote}>Payments are securely processed by Flutterwave. Each successful payment covers 30 days; renewal is started manually in the app.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10 },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  headerTitle: { flex: 1, color: colors.text, fontSize: 17, fontWeight: '700' },
  refresh: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primarySoft },
  content: { padding: 16, paddingBottom: 36, gap: 14 },
  intro: { gap: 5, marginBottom: 2 },
  title: { color: colors.text, fontSize: 24, lineHeight: 30, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 15, borderWidth: 1, padding: 14 },
  successNotice: { backgroundColor: colors.successSoft, borderColor: colors.success },
  pendingNotice: { backgroundColor: colors.warningSoft, borderColor: colors.warning },
  noticeText: { flex: 1, color: colors.text, fontSize: 13, lineHeight: 19 },
  currentCard: { backgroundColor: colors.successSoft, borderRadius: 18, borderWidth: 1, borderColor: colors.success, padding: 15, gap: 10 },
  currentHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  currentIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  currentLabel: { color: colors.muted, fontSize: 12, fontWeight: '500' },
  currentName: { color: colors.text, fontSize: 17, fontWeight: '700', marginTop: 2 },
  currentMeta: { color: colors.text, fontSize: 13, fontWeight: '600' },
  planChangeNote: { color: colors.secondaryText, fontSize: 12, lineHeight: 18 },
  activeBadge: { backgroundColor: colors.successSoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  activeBadgeText: { color: colors.success, fontSize: 11, fontWeight: '700' },
  tiers: { gap: 12 },
  tierCard: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 12 },
  currentTierCard: { borderColor: colors.primaryBorder },
  tierHeading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tierName: { color: colors.text, fontSize: 17, fontWeight: '700' },
  price: { color: colors.text, fontSize: 23, fontWeight: '700', marginTop: 5 },
  perMonth: { color: colors.muted, fontSize: 12, fontWeight: '500' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  feature: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  featureText: { color: colors.secondaryText, fontSize: 13, lineHeight: 18 },
  chooseButton: { minHeight: 46, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, marginTop: 2 },
  disabledButton: { backgroundColor: colors.backgroundTertiary },
  currentButton: { backgroundColor: colors.primarySoft },
  chooseText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  loading: { minHeight: 150, alignItems: 'center', justifyContent: 'center', gap: 10 },
  loadingText: { color: colors.muted, fontSize: 13 },
  footerNote: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 2 },
});
