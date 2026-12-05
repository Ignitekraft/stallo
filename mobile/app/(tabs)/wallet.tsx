import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon as Ionicons, type AppIconName } from '../../src/AppIcon';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '../../src/supabase';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace } from '../../src/workspace';
import { colors, useIconTileColors } from '../../src/theme';
import { LoadingOverlay } from '../../src/LoadingState';
import { PinKeypad } from '../../src/PinKeypad';
import { TransactionSuccessModal, type TransactionReceipt } from '../../src/TransactionSuccessModal';
import { walletTransactionReceipt, walletTransactionTitle, type WalletTransaction } from '../../src/walletTransactions';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';
import { openFlutterwaveCheckout, WALLET_CHECKOUT_RETURN_URL } from '../../src/flutterwaveCheckout';

type Service = 'AIRTIME' | 'DATA' | 'CABLE_TV' | 'ELECTRICITY';
type NetworkKey = 'mtn' | 'airtel' | 'glo' | '9mobile';
type CatalogItem = { id: string; name: string; price?: number; network?: string; validity?: string; biller?: string; available?: boolean };

const serviceOptions: { key: Service; label: string; icon: AppIconName; caption: string }[] = [
  { key: 'AIRTIME', label: 'Airtime', icon: 'call-outline', caption: 'Mobile top-ups' },
  { key: 'DATA', label: 'Data', icon: 'wifi-outline', caption: 'Data plans' },
  { key: 'CABLE_TV', label: 'Cable TV', icon: 'tv-outline', caption: 'TV subscriptions' },
  { key: 'ELECTRICITY', label: 'Electricity', icon: 'flash-outline', caption: 'Power bills' },
];
const networkOptions: { key: NetworkKey; label: string; image: number }[] = [
  { key: 'mtn', label: 'MTN', image: require('../../assets/mtn.png') },
  { key: 'airtel', label: 'Airtel', image: require('../../assets/airtel.png') },
  { key: 'glo', label: 'Glo', image: require('../../assets/glo.jpeg') },
  { key: '9mobile', label: '9mobile', image: require('../../assets/9mobile.jpeg') },
];

const catalogListKeys = ['data', 'items', 'results', 'products', 'plans', 'billers', 'providers', 'networks', 'result', 'response', 'payload'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrapCatalogItems(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) throw new Error('The service catalog response is invalid.');

  for (const key of catalogListKeys) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate.filter(isRecord);
    if (isRecord(candidate)) {
      const nested = findCatalogItems(candidate);
      if (nested) return nested;
    }
  }

  throw new Error('The service catalog response did not include a provider list.');
}

function findCatalogItems(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return null;
  for (const key of catalogListKeys) {
    const items = findCatalogItems(value[key]);
    if (items) return items;
  }
  return null;
}

function firstCatalogValue(...values: unknown[]): string {
  const value = values.find((candidate) =>
    (typeof candidate === 'string' || typeof candidate === 'number') && String(candidate).trim().length > 0
  );
  return value === undefined ? '' : String(value);
}

function networkKeyFromValue(value: string): NetworkKey | null {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized.includes('mtn')) return 'mtn';
  if (normalized.includes('airtel')) return 'airtel';
  if (normalized.includes('glo')) return 'glo';
  if (normalized.includes('9mobile') || normalized.includes('etisalat')) return '9mobile';
  return null;
}

function detectNetwork(phone: string): NetworkKey | null {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('234')) digits = `0${digits.slice(3)}`;
  if (!digits.startsWith('0') || digits.length < 4) return null;
  const prefix = digits.slice(0, 4);
  if (['0803', '0806', '0703', '0706', '0813', '0816', '0810', '0814', '0903', '0906', '0913', '0916', '0702'].includes(prefix)) return 'mtn';
  if (['0802', '0808', '0708', '0812', '0701', '0902', '0907', '0912'].includes(prefix)) return 'airtel';
  if (['0805', '0807', '0811', '0815', '0905', '0915'].includes(prefix)) return 'glo';
  if (['0809', '0817', '0818', '0909', '0908'].includes(prefix)) return '9mobile';
  return null;
}

function validityGroup(item: CatalogItem): string {
  const value = `${item.validity ?? ''} ${item.name}`.toLowerCase();
  const duration = value.match(/(\d+(?:\.\d+)?)\s*(day|days|daily|week|weeks|weekly|month|months|monthly|year|years|yearly)\b/);
  if (!duration) return 'Other';
  const count = Number(duration[1]);
  const unit = duration[2];
  const days = unit.startsWith('day') ? count : unit.startsWith('week') ? count * 7 : unit.startsWith('month') ? count * 30 : count * 365;
  if (days <= 1) return 'Daily';
  if (days <= 7) return 'Weekly';
  if (days <= 31) return 'Monthly';
  if (unit.startsWith('year') && count === 1) return 'Yearly';
  const months = Math.max(2, Math.round(days / 30));
  return months >= 12 ? `${Math.round(months / 12)} ${Math.round(months / 12) === 1 ? 'year' : 'years'}` : `${months} months`;
}

function validitySortValue(label: string): number {
  if (label === 'Daily') return 1;
  if (label === 'Weekly') return 7;
  if (label === 'Monthly') return 30;
  if (label === 'Yearly') return 365;
  const duration = label.match(/^(\d+)\s+(month|months|year|years)$/);
  if (!duration) return Number.POSITIVE_INFINITY;
  return Number(duration[1]) * (duration[2].startsWith('year') ? 365 : 30);
}

const formatMoney = (kobo: number | string) => `₦${(Number(kobo || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatBalance = (kobo: number) => `₦${Math.floor(Number(kobo || 0) / 100).toLocaleString()}`;
const transactionStatusColor = (status: string) => status === 'SUCCEEDED'
  ? colors.success
  : status === 'FAILED'
    ? colors.danger
    : colors.warning;
const receiptDate = (value?: unknown) => {
  const date = typeof value === 'string' ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toLocaleString() : date.toLocaleString();
};
const normalizePhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.startsWith('234') ? `0${digits.slice(3)}` : digits;
};
const displayTransactions = (items: WalletTransaction[]) => items.filter((item) => item.entry_type !== 'TOP_UP' || item.status === 'SUCCEEDED');
const newReference = () => `wallet_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

function ValidationCheck({ valid }: { valid: boolean }) {
  const scale = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (valid) {
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 22, bounciness: 7 }).start();
    } else {
      scale.setValue(0);
    }
  }, [scale, valid]);
  if (!valid) return null;
  return (
    <Animated.View style={[styles.validationCheck, { opacity: scale, transform: [{ scale }] }]}>
      <Ionicons name="checkmark" size={14} color={colors.onPrimary} />
    </Animated.View>
  );
}

export default function WalletScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ topup?: string; transaction_id?: string }>();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [businessName, setBusinessName] = useState('Stallo');
  const [balance, setBalance] = useState(0);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [service, setService] = useState<Service>('AIRTIME');
  const [selectedNetwork, setSelectedNetwork] = useState<NetworkKey | null>(null);
  const [networkManuallySelected, setNetworkManuallySelected] = useState(false);
  const [dataValidity, setDataValidity] = useState('');
  const [planPickerVisible, setPlanPickerVisible] = useState(false);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [initialCatalogReady, setInitialCatalogReady] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null);
  const [phone, setPhone] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [meterType, setMeterType] = useState<'prepaid' | 'postpaid'>('prepaid');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [topupVisible, setTopupVisible] = useState(false);
  const [topupAmount, setTopupAmount] = useState('');
  const [balanceVisible, setBalanceVisible] = useState(true);
  const [transactionPinConfigured, setTransactionPinConfigured] = useState(false);
  const [transactionPinPromptVisible, setTransactionPinPromptVisible] = useState(false);
  const topupPinPromptAfterDismiss = useRef(false);
  const [pinPurpose, setPinPurpose] = useState<'purchase' | 'topup'>('purchase');
  const [receipt, setReceipt] = useState<TransactionReceipt | null>(null);

  const request = useCallback(async (body: Record<string, unknown>) => {
    const { data, error } = await supabase.functions.invoke('wallet', { body: { ...body, organization_id: organizationId } });
    if (error) {
      if (error.context instanceof Response) {
        const detail = await error.context.clone().json().catch(() => null) as { error?: string } | null;
        throw new Error(detail?.error || `Wallet request failed (${error.context.status})`);
      }
      throw error;
    }
    return data as Record<string, any>;
  }, [organizationId]);

  const loadOverview = useCallback(async () => {
    if (!user) return;
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setBusinessName(workspace.organizationName || 'Stallo');
      const { data: hasPin, error: pinError } = await supabase.rpc('wallet_has_transaction_pin');
      if (pinError) throw pinError;
      setTransactionPinConfigured(hasPin === true);
      if (!workspace.organizationId) {
        setOrganizationId(null);
        setBalance(0);
        setTransactions([]);
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const { data, error } = await supabase.functions.invoke('wallet', { body: { action: 'overview', organization_id: workspace.organizationId } });
      if (error) {
        const body = error.context instanceof Response ? await error.context.clone().json().catch(() => null) as { error?: string } | null : null;
        throw new Error(body?.error || error.message);
      }
      setBalance(Number(data?.balance_kobo || 0));
      const recentTransactions = (data?.transactions ?? []) as WalletTransaction[];
      setTransactions(displayTransactions(recentTransactions));
      const pendingTopups = recentTransactions.filter((item) => item.entry_type === 'TOP_UP' && item.status === 'PENDING').slice(0, 3);
      if (pendingTopups.length) {
        await Promise.all(pendingTopups.map(async (item) => {
          const { error: statusError } = await supabase.functions.invoke('wallet', {
            body: { action: 'topup-status', organization_id: workspace.organizationId, provider_reference: item.client_reference },
          });
          if (statusError) console.error('Could not reconcile pending wallet top-up:', statusError);
        }));
        const { data: refreshed, error: refreshError } = await supabase.functions.invoke('wallet', {
          body: { action: 'overview', organization_id: workspace.organizationId },
        });
        if (refreshError) throw refreshError;
        setBalance(Number(refreshed?.balance_kobo || 0));
        setTransactions(displayTransactions((refreshed?.transactions ?? []) as WalletTransaction[]));
      }
    } catch (error) {
      console.error('Could not load wallet:', error);
      Alert.alert('Wallet unavailable', friendlyErrorMessage(error, 'We couldn’t load your wallet. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useFocusEffect(useCallback(() => { void loadOverview(); }, [loadOverview]));

  useFocusEffect(useCallback(() => {
    let active = true;
    const loadCatalog = async () => {
      if (!organizationId) return;
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const result = await request({ action: 'catalog', service });
        const source = unwrapCatalogItems(result);
        const items: CatalogItem[] = source.map((raw) => {
          const id = service === 'DATA' || service === 'CABLE_TV' || service === 'ELECTRICITY'
            ? firstCatalogValue(raw.planId, raw.plan_id, raw.id, raw.productId, raw.product_id, raw.productCode, raw.product_code, raw.code)
            : firstCatalogValue(raw.id, raw.networkId, raw.network_id, raw.billerId, raw.biller_id, raw.billerCode, raw.biller_code, raw.providerId, raw.provider_id, raw.providerCode, raw.provider_code, raw.productId, raw.product_id, raw.biller, raw.code);
          const name = firstCatalogValue(raw.name, raw.network, raw.networkName, raw.network_name, raw.billerName, raw.biller_name, raw.providerName, raw.provider_name, raw.biller, raw.disco, raw.service) || 'Service';
          return {
            id,
            name,
            price: Number(raw.price ?? raw.retailPrice ?? raw.retail_price ?? 0),
            network: typeof raw.network === 'string'
              ? raw.network
              : typeof raw.networkName === 'string'
              ? raw.networkName
              : typeof raw.network_name === 'string'
              ? raw.network_name
              : undefined,
            validity: typeof raw.validity === 'string'
              ? raw.validity
              : typeof raw.validityPeriod === 'string'
              ? raw.validityPeriod
              : typeof raw.validity_period === 'string'
              ? raw.validity_period
              : typeof raw.duration === 'string'
              ? raw.duration
              : undefined,
            biller: typeof raw.billerId === 'string' ? raw.billerId : typeof raw.biller_id === 'string' ? raw.biller_id : typeof raw.biller === 'string' ? raw.biller : undefined,
            available: raw.available !== false,
          };
        }).filter((item) => Boolean(item.id));
        if (source.length > 0 && items.length === 0) {
          throw new Error('The provider returned service options without usable IDs.');
        }
        if (active) {
          setCatalog(items);
          setSelectedItem((current) => current ? items.find((item) => item.id === current.id) ?? null : null);
        }
      } catch (error) {
        console.warn('Could not load VTU catalog:', error);
        if (active) {
          setCatalog([]);
          setSelectedItem(null);
          setCatalogError(friendlyErrorMessage(error, 'We couldn’t load available services. Please try again.'));
        }
      } finally {
        if (active) {
          setCatalogLoading(false);
          setInitialCatalogReady(true);
        }
      }
    };
    void loadCatalog();
    return () => { active = false; };
  }, [catalogRefresh, organizationId, request, service]));

  useEffect(() => {
    if (service !== 'AIRTIME' && service !== 'DATA') return;
    if (!networkManuallySelected) setSelectedNetwork(detectNetwork(phone));
    setSelectedItem(null);
    setDataValidity('');
  }, [networkManuallySelected, phone, service]);

  useEffect(() => {
    const topupReference = params.topup;
    if (!topupReference || !organizationId) return;
    let active = true;
    const verifyTopup = async () => {
      setBusy(true);
      try {
        const result = await request({ action: 'topup-status', provider_reference: topupReference });
        if (!active) return;
        await loadOverview();
        if (result.status === 'SUCCEEDED') {
          const transaction = result.transaction as Record<string, unknown> | undefined;
          const amountKobo = Number(transaction?.amount_kobo);
          if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
            throw new Error('The wallet was funded, but receipt details are unavailable.');
          }
          setReceipt({
            businessName,
            title: 'Wallet top-up',
            amount: formatMoney(amountKobo),
            reference: typeof transaction?.client_reference === 'string' ? transaction.client_reference : topupReference,
            date: receiptDate(transaction?.created_at),
            status: 'SUCCEEDED',
            details: 'Flutterwave wallet top-up',
          });
        } else {
          Alert.alert('Payment pending', 'We have not confirmed this payment yet. Pull down to refresh your wallet shortly.');
        }
      } catch (error) {
        if (!active) return;
        console.error('Could not verify wallet top-up:', error);
        Alert.alert('Could not confirm payment', friendlyErrorMessage(error, 'We couldn’t confirm the payment. Refresh your wallet to check its latest status.'));
      } finally {
        if (active) setBusy(false);
      }
    };
    void verifyTopup();
    return () => { active = false; };
  }, [businessName, params.topup, organizationId, request, loadOverview]);

  const validItems = useMemo(() => catalog.filter((item) => item.available !== false), [catalog]);
  const detectedNetwork = useMemo(() => detectNetwork(phone), [phone]);
  const networkItems = useMemo(() => selectedNetwork
    ? validItems.filter((item) => networkKeyFromValue(`${item.network ?? ''} ${item.name}`) === selectedNetwork)
    : [], [selectedNetwork, validItems]);
  const availableValidity = useMemo(() => {
    const groups = new Set(networkItems.map(validityGroup));
    return [...groups].sort((left, right) => validitySortValue(left) - validitySortValue(right));
  }, [networkItems]);
  const dataPlans = useMemo(() => networkItems.filter((item) => validityGroup(item) === dataValidity), [dataValidity, networkItems]);
  const usesProduct = service === 'DATA' || service === 'CABLE_TV';
  const recipient = service === 'AIRTIME' || service === 'DATA' ? phone : accountNumber;
  const serviceAmount = service === 'AIRTIME' || service === 'ELECTRICITY' ? Math.round(Number(amount) * 100) : Number(selectedItem?.price || 0);
  const validPhone = normalizePhone(phone).length === 11 && /^0\d{10}$/.test(normalizePhone(phone));
  const validAirtimeAmount = Number.isSafeInteger(Number(amount)) && Number(amount) >= 50;
  const purchaseDisabled = busy
    || catalogLoading
    || Boolean(catalogError)
    || (service === 'AIRTIME' && !selectedNetwork)
    || (usesProduct && !selectedItem)
    || (service === 'ELECTRICITY' && !selectedItem)
    || ((service === 'AIRTIME' || service === 'DATA') && !validPhone)
    || (service === 'AIRTIME' && !validAirtimeAmount);

  useEffect(() => {
    if (service === 'DATA') {
      const nextValidity = availableValidity.includes(dataValidity) ? dataValidity : availableValidity[0] ?? '';
      setDataValidity(nextValidity);
      setSelectedItem((current) => dataPlans.some((item) => item.id === current?.id) ? current : null);
    }
  }, [availableValidity, dataPlans, dataValidity, service]);

  const startTopup = async (transactionPin?: string, pinFlow = false) => {
    const value = Number(topupAmount);
    if (!Number.isFinite(value) || value < 100 || value > 1_000_000) {
      Alert.alert('Check the amount', 'Top-ups must be between ₦100 and ₦1,000,000.');
      return;
    }
    if (!transactionPin) {
      setPinPurpose('topup');
      topupPinPromptAfterDismiss.current = true;
      setTopupVisible(false);
      if (Platform.OS !== 'ios') {
        setTimeout(() => {
          if (topupPinPromptAfterDismiss.current) {
            topupPinPromptAfterDismiss.current = false;
            setTransactionPinPromptVisible(true);
          }
        }, 350);
      }
      return;
    }
    setBusy(true);
    try {
      const result = await request({ action: 'topup', amount_kobo: Math.round(value * 100), client_reference: newReference(), transaction_pin: transactionPin });
      if (typeof result.checkout_url !== 'string') throw new Error('Flutterwave did not return a checkout link.');
      setTopupVisible(false);
      try {
        const checkoutResult = await openFlutterwaveCheckout(result.checkout_url, WALLET_CHECKOUT_RETURN_URL);
        if (checkoutResult.type === 'success') {
          const callback = new URL(checkoutResult.url);
          const topupReference = callback.searchParams.get('topup');
          const transactionId = callback.searchParams.get('transaction_id');
          if (topupReference) {
            router.replace({
              pathname: '/(tabs)/wallet',
              params: {
                topup: topupReference,
                ...(transactionId && /^\d+$/.test(transactionId) ? { transaction_id: transactionId } : {}),
              },
            });
          }
        }
      } catch (error) {
        console.error('Could not open Flutterwave checkout:', error);
        Alert.alert('Could not open checkout', 'Your wallet was not funded. Return to the wallet and try again.');
      }
      setTransactionPinPromptVisible(false);
    } catch (error) {
      console.error('Could not initialize wallet top-up:', error);
      if (pinFlow) throw error;
      Alert.alert('Could not start top-up', friendlyErrorMessage(error, 'We couldn’t start the top-up. Refresh your wallet before trying again.'));
    } finally {
      setBusy(false);
    }
  };

  const showTopupPinPrompt = () => {
    if (!topupPinPromptAfterDismiss.current) return;
    topupPinPromptAfterDismiss.current = false;
    setTransactionPinPromptVisible(true);
  };

  const verifyRecipient = async () => {
    if (!selectedItem || !recipient.trim()) {
      Alert.alert('Details required', 'Choose a service and enter the account or meter number.');
      return;
    }
    setBusy(true);
    try {
      const result = await request({
        action: 'verify',
        service,
        recipient,
        product_id: selectedItem.id,
        meter_type: meterType,
      });
      const status = String(result.status ?? result.data?.status ?? '').toLowerCase();
      if (status !== 'valid') throw new Error(status === 'invalid' ? 'The account details could not be verified.' : 'The provider could not verify this account yet.');
      setVerified(true);
      const name = result.customerName ?? result.data?.customerName;
      Alert.alert('Account verified', name ? `Account name: ${name}` : 'The account is ready for payment.');
    } catch (error) {
      console.error('Could not verify utility account:', error);
      Alert.alert('Verification failed', friendlyErrorMessage(error, 'We couldn’t verify those details. Check the account number and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const buyService = async (transactionPin?: string, pinFlow = false) => {
    if (service === 'AIRTIME' && !selectedNetwork) {
      Alert.alert('Choose a network', 'Select a mobile network before purchasing airtime.');
      return;
    }
    if ((service === 'AIRTIME' || service === 'DATA') && !phone.trim()) {
      Alert.alert('Phone number required', 'Enter the Nigerian phone number to receive this service.');
      return;
    }
    if ((service === 'AIRTIME' || service === 'DATA') && !validPhone) {
      Alert.alert('Invalid phone number', 'Enter a valid 11-digit Nigerian phone number.');
      return;
    }
    if (service === 'AIRTIME' && !validAirtimeAmount) {
      Alert.alert('Invalid airtime amount', 'Airtime purchases must be at least ₦50 and use whole naira.');
      return;
    }
    if ((service === 'CABLE_TV' || service === 'ELECTRICITY') && !verified) {
      Alert.alert('Verify account first', 'Confirm the account details before continuing.');
      return;
    }
    if (usesProduct && !selectedItem) {
      Alert.alert('Choose a plan', 'Select a service plan to continue.');
      return;
    }
    if (!Number.isSafeInteger(serviceAmount) || serviceAmount <= 0) {
      Alert.alert('Check the amount', 'Enter a valid service amount.');
      return;
    }
    if (serviceAmount > balance) {
      Alert.alert('Insufficient wallet balance', 'Top up your business wallet before purchasing this service.');
      return;
    }
    if (!transactionPin) {
      setPinPurpose('purchase');
      setTransactionPinPromptVisible(true);
      return;
    }
    setBusy(true);
    try {
      const clientReference = newReference();
      const result = await request({
        action: 'purchase',
        service,
        amount_kobo: serviceAmount,
        transaction_pin: transactionPin,
        client_reference: clientReference,
        ...(usesProduct || service === 'ELECTRICITY' ? { product_id: selectedItem?.id } : {}),
        ...(service === 'AIRTIME' && selectedNetwork ? { network_id: selectedNetwork } : {}),
        recipient,
        meter_type: meterType,
      });
      await loadOverview();
      const state = String(result.transaction?.status ?? 'PROCESSING');
      if (state === 'SUCCEEDED') {
        const transaction = result.transaction as Record<string, unknown>;
        const network = networkOptions.find((option) => option.key === selectedNetwork)?.label;
        const details = service === 'DATA' || service === 'CABLE_TV'
          ? selectedItem?.name
          : service === 'ELECTRICITY'
            ? `${selectedItem?.name ?? 'Electricity'} · ${meterType}`
            : undefined;
        setReceipt({
          businessName,
          title: selectedLabel,
          amount: formatMoney(serviceAmount),
          reference: typeof transaction?.client_reference === 'string' ? transaction.client_reference : clientReference,
          date: receiptDate(transaction?.created_at),
          status: 'SUCCEEDED',
          recipient: recipient || undefined,
          network: service === 'AIRTIME' || service === 'DATA' ? network : undefined,
          details,
        });
      }
      else if (state === 'FAILED') Alert.alert('Purchase failed', 'The wallet debit has been reversed.');
      else Alert.alert('Purchase processing', 'We are confirming delivery. Your wallet balance is reserved until the provider confirms the result.');
      setVerified(false);
      setPhone('');
      setAccountNumber('');
      setTransactionPinPromptVisible(false);
    } catch (error) {
      console.error('Could not complete VTU purchase:', error);
      if (pinFlow) throw error;
      Alert.alert('Purchase unavailable', friendlyErrorMessage(error, 'We couldn’t confirm this purchase. Check your transaction history before trying again.'));
    } finally {
      setBusy(false);
    }
  };

  const selectedLabel = serviceOptions.find((option) => option.key === service)?.label ?? 'Service';

  const openTransactionReceipt = async (item: WalletTransaction) => {
    let transaction = item;
    if (item.entry_type === 'VTU_PURCHASE' && item.status === 'PROCESSING') {
      try {
        const result = await request({ action: 'transaction-status', provider_reference: item.client_reference });
        const latest = result.transaction as Record<string, unknown> | undefined;
        if (latest) {
          transaction = {
            ...item,
            ...(typeof latest.status === 'string' ? { status: latest.status } : {}),
            ...(typeof latest.provider_reference === 'string' ? { provider_reference: latest.provider_reference } : {}),
            ...(typeof latest.balance_after_kobo === 'number' || typeof latest.balance_after_kobo === 'string'
              ? { balance_after_kobo: latest.balance_after_kobo }
              : {}),
          };
          void loadOverview();
        }
      } catch (error) {
        console.error('Could not refresh wallet transaction:', error);
        Alert.alert('Status unavailable', friendlyErrorMessage(error, 'We couldn’t check the transaction status. Refresh transaction history to try again.'));
      }
    }
    setReceipt(walletTransactionReceipt(transaction, businessName));
  };

  const openTransactionHistory = () => router.push('/transaction-history');
  const screenLoading = loading || (organizationId !== null && !initialCatalogReady);

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Wallet</Text>
          <Text style={styles.subtitle}>Funds and business services</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Transaction history"
          onPress={openTransactionHistory}
          hitSlop={8}
          style={[styles.historyButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}
        >
          <Ionicons name="time-outline" size={22} color={iconTileColors.foreground(colors.primaryForeground)} />
        </Pressable>
      </View>
      {!organizationId && !loading ? (
        <View style={styles.empty}><Ionicons name="wallet-outline" size={28} color={colors.primaryForeground} /><Text style={styles.emptyTitle}>Set up your workspace</Text><Text style={styles.muted}>Your business wallet will be available when you join a workspace.</Text></View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void loadOverview(); }} tintColor={colors.primaryForeground} />}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.balanceCard}>
            <View style={styles.balanceTop}>
              <View style={styles.balanceDetails}>
                <View style={styles.balanceLabelRow}>
                  <Text style={[styles.balanceLabel, isDark && styles.darkBalanceText]}>Available balance</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={balanceVisible ? 'Hide wallet balance' : 'Show wallet balance'}
                    onPress={() => setBalanceVisible((visible) => !visible)}
                    hitSlop={8}
                    style={styles.balanceVisibility}
                  >
                    <Ionicons name={balanceVisible ? 'eye-outline' : 'eye-off-outline'} size={17} color={isDark ? '#000000' : colors.brandCardText} />
                  </Pressable>
                </View>
                <View style={styles.balanceValueRow}>
                  <Text style={[styles.balanceValue, isDark && styles.darkBalanceText]} numberOfLines={1} adjustsFontSizeToFit>
                    <Text style={styles.balanceCurrency}>₦</Text>
                    {balanceVisible ? formatBalance(balance).slice(1) : '••••••'}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => setTopupVisible(true)}
                style={[styles.fundButton, isDark && styles.fundButtonDark]}
              >
                <Ionicons name="add" size={17} color={isDark ? colors.primary : colors.onPrimary} />
                <Text style={[styles.fundText, isDark && styles.fundTextDark]}>Add funds</Text>
              </Pressable>
            </View>
            <View style={styles.securePayments}>
              <Ionicons name="shield-checkmark" size={14} color={isDark ? colors.success : colors.brandCardIconSurface} />
              <Text style={[styles.balanceFootnote, isDark && styles.darkBalanceText]}>Secure payments</Text>
            </View>
          </View>

          <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>Pay for a service</Text><Text style={styles.muted}>Airtime, data and essential bills</Text></View>
          <View style={styles.services}>
            {serviceOptions.map((option) => (
              <Pressable key={option.key} onPress={() => { setService(option.key); setSelectedItem(null); setNetworkManuallySelected(false); setVerified(false); }} style={[styles.serviceCard, service === option.key && styles.serviceCardActive, !isDark && styles.lightCardBorder]}>
                <View style={[styles.serviceIcon, service === option.key && styles.serviceIconActive, { backgroundColor: iconTileColors.background(service === option.key ? colors.primary : colors.primarySoft) }]}><Ionicons name={option.icon} size={18} color={iconTileColors.foreground(service === option.key ? colors.onPrimary : colors.primaryForeground)} /></View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.serviceName, service === option.key && styles.serviceNameActive]}>{option.label}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.purchaseCard}>
            <View style={styles.cardHeading}><View><Text style={styles.cardTitle}>{selectedLabel}</Text><Text style={styles.muted}>{serviceOptions.find((option) => option.key === service)?.caption}</Text></View><Ionicons name={serviceOptions.find((option) => option.key === service)?.icon ?? 'wallet-outline'} size={21} color={colors.primaryForeground} /></View>
            {catalogError ? (
              <View style={styles.catalogError}><Text style={styles.errorText}>{catalogError}</Text><Pressable onPress={() => setCatalogRefresh((current) => current + 1)}><Text style={styles.retryText}>Try again</Text></Pressable></View>
            ) : null}
            {!catalogLoading && !catalogError && (service === 'AIRTIME' || service === 'DATA') && (
              <>
                <View style={styles.networkHeading}>
                  <Text style={styles.fieldLabel}>Network</Text>
                  {selectedNetwork && (
                    <Text style={styles.detectedNetwork}>
                      {networkManuallySelected ? 'Selected manually' : 'Detected automatically'}
                    </Text>
                  )}
                </View>
                <View style={styles.networkGrid}>
                  {networkOptions.map((option) => (
                    <Pressable
                      key={option.key}
                      accessibilityRole="button"
                      accessibilityLabel={`${option.label}${selectedNetwork === option.key ? ', selected' : ''}`}
                      onPress={() => {
                        setNetworkManuallySelected(true);
                        setSelectedNetwork(option.key);
                      }}
                      style={[styles.networkOption, selectedNetwork === option.key && styles.networkOptionActive]}
                    >
                      <Image source={option.image} style={styles.networkLogo} resizeMode="contain" />
                      <Text style={styles.networkLabel}>{option.label}</Text>
                    </Pressable>
                  ))}
                </View>
                  <View style={styles.validatedInputWrap}>
                    <TextInput
                      value={phone}
                      onChangeText={(value) => { setPhone(value); setVerified(false); }}
                      style={[styles.input, styles.validatedInput]}
                      placeholder="Recipient phone number"
                      keyboardType="phone-pad"
                    />
                    <ValidationCheck valid={validPhone} />
                  </View>
                  {!!phone && !validPhone && <Text style={styles.inputError}>Enter an 11-digit Nigerian phone number.</Text>}
                {service === 'DATA' && (
                  <>
                    <Text style={styles.fieldLabel}>Validity period</Text>
                    {availableValidity.length ? (
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.validityList}>
                        {availableValidity.map((period) => (
                          <Pressable
                            key={period}
                            accessibilityRole="button"
                            accessibilityState={{ selected: dataValidity === period }}
                            onPress={() => {
                              setDataValidity(period);
                              setSelectedItem(null);
                            }}
                            style={[styles.validityOption, dataValidity === period && styles.validityOptionActive]}
                          >
                            <Text style={[styles.validityText, dataValidity === period && styles.validityTextActive]}>{period}</Text>
                          </Pressable>
                        ))}
                      </ScrollView>
                    ) : (
                      <Text style={styles.muted}>{selectedNetwork ? 'No data plans are available for this network.' : 'Enter a phone number or select a network to continue.'}</Text>
                    )}
                    <Text style={styles.fieldLabel}>Data plan</Text>
                    <Pressable
                      disabled={!dataPlans.length}
                      accessibilityRole="button"
                      accessibilityLabel="Choose a data plan"
                      onPress={() => setPlanPickerVisible(true)}
                      style={[styles.planDropdown, !dataPlans.length && styles.buttonDisabled]}
                    >
                      <Text numberOfLines={1} style={selectedItem ? styles.planDropdownValue : styles.planDropdownPlaceholder}>
                        {selectedItem ? `${selectedItem.name} · ${formatMoney(selectedItem.price ?? 0)}` : 'Select a data plan'}
                      </Text>
                      <Ionicons name="chevron-down" size={18} color={colors.muted} />
                    </Pressable>
                  </>
                )}
              </>
            )}
            {!catalogLoading && !catalogError && (service === 'CABLE_TV' || service === 'ELECTRICITY') && (
              <>
                <Text style={styles.fieldLabel}>{service === 'CABLE_TV' ? 'TV plan' : 'Electricity provider'}</Text>
                <FlatList
                  horizontal
                  data={validItems}
                  keyExtractor={(item) => item.id}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.planList}
                  ListEmptyComponent={
                    <View style={styles.catalogEmpty}>
                      <Text style={styles.muted}>The payment provider returned no options. Confirm this service is enabled, then retry.</Text>
                      <Pressable onPress={() => setCatalogRefresh((current) => current + 1)}>
                        <Text style={styles.retryText}>Retry provider catalog</Text>
                      </Pressable>
                    </View>
                  }
                  renderItem={({ item }) => {
                    const active = selectedItem?.id === item.id;
                    return <Pressable onPress={() => { setSelectedItem(item); setVerified(false); }} style={[styles.plan, active && styles.planActive]}>
                      <Text style={[styles.planName, active && styles.planNameActive]} numberOfLines={1}>{item.name}</Text>
                      <Text style={[styles.planPrice, active && styles.planNameActive]}>{formatMoney(item.price ?? 0)}</Text>
                      {item.validity && <Text style={styles.planMeta}>{item.validity}</Text>}
                    </Pressable>;
                  }}
                />
              </>
            )}
            {(service === 'CABLE_TV' || service === 'ELECTRICITY') && (
              <>
                <TextInput value={accountNumber} onChangeText={(value) => { setAccountNumber(value); setVerified(false); }} style={styles.input} placeholder={service === 'CABLE_TV' ? 'Smartcard number' : 'Meter number'} keyboardType="number-pad" />
                {service === 'ELECTRICITY' && (
                  <View style={styles.meterTypes}>
                    {(['prepaid', 'postpaid'] as const).map((value) => <Pressable key={value} onPress={() => { setMeterType(value); setVerified(false); }} style={[styles.meterOption, meterType === value && styles.meterOptionActive]}><Text style={[styles.meterText, meterType === value && styles.meterTextActive]}>{value}</Text></Pressable>)}
                  </View>
                )}
              </>
            )}
            {service === 'AIRTIME' && (
              <>
                <View style={styles.validatedInputWrap}>
                  <TextInput value={amount} onChangeText={setAmount} style={[styles.input, styles.validatedInput]} placeholder="Amount in naira" keyboardType="number-pad" />
                  <ValidationCheck valid={validAirtimeAmount} />
                </View>
                {!!amount && !validAirtimeAmount && <Text style={styles.inputError}>Minimum airtime purchase is ₦50.</Text>}
              </>
            )}
            {service === 'ELECTRICITY' && <TextInput value={amount} onChangeText={setAmount} style={styles.input} placeholder="Bill amount in naira" keyboardType="decimal-pad" />}
            {(service === 'CABLE_TV' || service === 'ELECTRICITY') && <Pressable disabled={busy || !selectedItem} onPress={() => void verifyRecipient()} style={styles.secondaryButton}><Text style={styles.secondaryText}>{verified ? 'Account verified' : 'Verify account'}</Text></Pressable>}
            <View style={styles.purchaseSummary}><Text style={styles.muted}>Pay from business wallet</Text><Text style={styles.summaryPrice}>{formatMoney(serviceAmount || 0)}</Text></View>
            <Pressable disabled={purchaseDisabled} onPress={() => void buyService()} style={[styles.purchaseButton, purchaseDisabled && styles.buttonDisabled]}>
              <Text style={styles.purchaseButtonText}>{busy ? 'Please wait…' : `Continue with ${selectedLabel.toLowerCase()}`}</Text><Ionicons name="arrow-forward" size={17} color={colors.onPrimary} />
            </Pressable>
          </View>

          <View style={styles.activityHeading}>
            <View>
              <Text style={styles.sectionTitle}>Recent history</Text>
              <Text style={styles.muted}>Your latest wallet transactions</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={openTransactionHistory}
              hitSlop={8}
              style={styles.viewAll}
            >
              <Text style={styles.viewAllText}>View All</Text>
            </Pressable>
          </View>
          <View style={styles.activityCard}>
            {transactions.length ? transactions.slice(0, 5).map((item) => {
              const isPending = item.status === 'PENDING' || item.status === 'PROCESSING';
              const amountStyle = isPending
                ? styles.pendingAmount
                : item.direction === 'CREDIT'
                  ? styles.credit
                  : styles.debit;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`View ${walletTransactionTitle(item)} receipt`}
                  onPress={() => void openTransactionReceipt(item)}
                  style={[styles.transaction, !isDark && styles.lightCardBorder]}
                >
                  <View style={[styles.transactionIcon, item.direction === 'CREDIT' ? styles.inboundIcon : styles.outboundIcon, item.direction === 'DEBIT' && { backgroundColor: iconTileColors.background(colors.dangerSoft) }]}>
                    <Ionicons name={item.direction === 'CREDIT' ? 'arrow-down' : 'arrow-up'} size={17} color={iconTileColors.foreground(item.direction === 'CREDIT' ? colors.primary : colors.danger)} />
                  </View>
                  <View style={styles.transactionText}>
                    <Text style={styles.transactionTitle}>{walletTransactionTitle(item)}</Text>
                    <Text style={styles.transactionDate}>{new Date(item.created_at).toLocaleString()}</Text>
                    <Text style={[styles.transactionStatus, { color: transactionStatusColor(item.status) }, item.status === 'SUCCEEDED' && !isDark && styles.transactionStatusSucceededLight]}>{item.status.toLowerCase()}</Text>
                  </View>
                  <View style={styles.transactionTrailing}>
                    <Text style={[styles.transactionAmount, amountStyle]}>
                      {isPending ? formatMoney(item.amount_kobo) : `${item.direction === 'CREDIT' ? '+' : '-'}${formatMoney(item.amount_kobo)}`}
                    </Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                  </View>
                </Pressable>
              );
            }) : <Text style={styles.noActivity}>Your wallet activity will appear here.</Text>}
          </View>
        </ScrollView>
      )}
      <Modal visible={topupVisible} transparent animationType="slide" onDismiss={showTopupPinPrompt} onRequestClose={() => setTopupVisible(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss wallet top-up" onPress={() => setTopupVisible(false)} style={StyleSheet.absoluteFill} />
          <View style={styles.modalSheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.cardHeading}><View><Text style={styles.cardTitle}>Add funds</Text><Text style={styles.muted}>Secure checkout powered by Flutterwave</Text></View><Pressable onPress={() => setTopupVisible(false)} style={[styles.close, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="close" size={19} color={iconTileColors.foreground(colors.muted)} /></Pressable></View>
            <Text style={styles.fieldLabel}>Amount in naira</Text>
            <TextInput value={topupAmount} onChangeText={setTopupAmount} style={styles.input} placeholder="e.g. 5000" keyboardType="decimal-pad" autoFocus />
            <Text style={styles.topupHint}>Minimum ₦100 · maximum ₦1,000,000</Text>
            <Pressable disabled={busy} onPress={() => void startTopup()} style={[styles.purchaseButton, busy && styles.buttonDisabled]}><Text style={styles.purchaseButtonText}>{busy ? 'Opening checkout…' : 'Continue to payment'}</Text><Ionicons name="open-outline" size={17} color={colors.onPrimary} /></Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal visible={planPickerVisible} transparent animationType="slide" onRequestClose={() => setPlanPickerVisible(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss data plan selector" onPress={() => setPlanPickerVisible(false)} style={StyleSheet.absoluteFill} />
          <View style={styles.modalSheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.cardHeading}>
              <View><Text style={styles.cardTitle}>Choose a data plan</Text><Text style={styles.muted}>{selectedNetwork ? networkOptions.find((item) => item.key === selectedNetwork)?.label : ''} · {dataValidity}</Text></View>
              <Pressable onPress={() => setPlanPickerVisible(false)} style={[styles.close, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="close" size={19} color={iconTileColors.foreground(colors.muted)} /></Pressable>
            </View>
            <FlatList
              data={dataPlans}
              keyExtractor={(item) => item.id}
              style={styles.planPickerList}
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => { setSelectedItem(item); setPlanPickerVisible(false); }}
                  style={[styles.planPickerOption, selectedItem?.id === item.id && styles.planActive]}
                >
                  <View style={styles.planPickerCopy}>
                    <Text style={styles.planPickerName}>{item.name}</Text>
                    {!!item.validity && <Text style={styles.planMeta}>{item.validity}</Text>}
                  </View>
                  <Text style={styles.planPickerPrice}>{formatMoney(item.price ?? 0)}</Text>
                </Pressable>
              )}
            />
          </View>
        </View>
      </Modal>
      <PinKeypad
        mode={transactionPinConfigured ? 'verify' : 'setup'}
        pinLength={4}
        title={transactionPinConfigured ? 'Enter transaction PIN' : 'Set transaction PIN'}
        description={transactionPinConfigured
          ? `Authorize this wallet ${pinPurpose === 'topup' ? 'top-up' : 'purchase'} with your four-digit PIN.`
          : 'Set a four-digit PIN to authorize wallet transactions.'}
        variant="modal"
        visible={transactionPinPromptVisible}
        onVerify={async (pin) => {
          if (pinPurpose === 'topup') await startTopup(pin, true);
          else await buyService(pin, true);
          return true;
        }}
        onSet={async (pin) => {
          const { data: pinSaved, error } = await supabase.rpc('wallet_set_transaction_pin', { _pin: pin });
          if (error) throw error;
          if (pinSaved !== true) throw new Error('Transaction PIN change was not authorized.');
          setTransactionPinConfigured(true);
          if (pinPurpose === 'topup') await startTopup(pin, true);
          else await buyService(pin, true);
        }}
        onComplete={() => setTransactionPinPromptVisible(false)}
        onCancel={() => setTransactionPinPromptVisible(false)}
      />
      <TransactionSuccessModal receipt={receipt} onClose={() => setReceipt(null)} />
      {(screenLoading || catalogLoading) && <LoadingOverlay label="Loading wallet and service options" />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  title: { color: colors.text, fontSize: 22, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 3 },
  historyButton: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  content: { padding: 16, gap: 12, paddingBottom: 36 },
  balanceCard: { paddingHorizontal: 18, paddingVertical: 13, borderRadius: 22, backgroundColor: colors.brandCardSurface, borderWidth: 1, borderColor: colors.brandCardBorder, shadowColor: colors.brandCardSurface, shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 2 },
  balanceTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  balanceDetails: { flex: 1, minWidth: 0 },
  balanceLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  balanceLabel: { color: colors.brandCardSecondary, fontSize: 12, fontWeight: '500' },
  darkBalanceText: { color: '#000000' },
  balanceValueRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  balanceValue: { flexShrink: 1, color: colors.brandCardText, fontSize: 28.5, fontWeight: '700', letterSpacing: -0.5 },
  balanceCurrency: { fontSize: 27, fontWeight: '700' },
  balanceVisibility: { width: 24, height: 21, alignItems: 'center', justifyContent: 'center' },
  fundButton: { minHeight: 42, minWidth: 102, paddingHorizontal: 10, borderRadius: 13, backgroundColor: colors.primary, flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'center' },
  fundButtonDark: { backgroundColor: '#000000' },
  fundText: { color: colors.onPrimary, fontSize: 11, fontWeight: '700' },
  fundTextDark: { color: colors.primary },
  securePayments: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, marginTop: 10 },
  balanceFootnote: { color: colors.brandCardSecondary, fontSize: 10, textAlign: 'center' },
  sectionHeading: { gap: 3, marginTop: 7 },
  activityHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 },
  viewAll: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 2 },
  viewAllText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 11 },
  services: { flexDirection: 'row', gap: 6 },
  serviceCard: { flex: 1, minWidth: 0, minHeight: 78, borderRadius: 15, paddingHorizontal: 3, paddingVertical: 8, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  lightCardBorder: { borderColor: 'rgba(0, 0, 0, 0.072)' },
  serviceCardActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  serviceIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  serviceIconActive: { backgroundColor: colors.primary },
  serviceName: { maxWidth: '100%', color: colors.text, fontSize: 10, fontWeight: '600', textAlign: 'center' },
  serviceNameActive: { color: colors.primaryForeground },
  purchaseCard: { padding: 15, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, gap: 11 },
  cardHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  fieldLabel: { color: colors.text, fontSize: 11, fontWeight: '600', marginBottom: -5 },
  networkHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  detectedNetwork: { color: colors.success, fontSize: 10, fontWeight: '600' },
  networkGrid: { flexDirection: 'row', gap: 8 },
  networkOption: { flex: 1, minWidth: 0, alignItems: 'center', gap: 5, paddingVertical: 8, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  networkOptionActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  networkLogo: { width: 40, height: 40, borderRadius: 8 },
  networkLabel: { color: colors.text, fontSize: 10, fontWeight: '600' },
  validatedInputWrap: { position: 'relative', justifyContent: 'center' },
  validatedInput: { paddingRight: 44 },
  validationCheck: { position: 'absolute', right: 12, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  inputError: { color: colors.danger, fontSize: 10, marginTop: -7 },
  validityList: { gap: 7, paddingVertical: 2 },
  validityOption: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 11, backgroundColor: colors.card },
  validityOptionActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  validityText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  validityTextActive: { color: colors.primaryForeground },
  planDropdown: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.card, paddingHorizontal: 13 },
  planDropdownValue: { flex: 1, color: colors.text, fontSize: 12, fontWeight: '600' },
  planDropdownPlaceholder: { flex: 1, color: colors.muted, fontSize: 12 },
  planPickerList: { maxHeight: 360 },
  planPickerOption: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 13, backgroundColor: colors.card, paddingHorizontal: 13, paddingVertical: 9 },
  planPickerCopy: { flex: 1, gap: 4 },
  planPickerName: { color: colors.text, fontSize: 12, fontWeight: '600' },
  planPickerPrice: { color: colors.text, fontSize: 13, fontWeight: '700' },
  planList: { gap: 8, paddingVertical: 2 },
  plan: { minWidth: 92, maxWidth: 170, paddingHorizontal: 11, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  planActive: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  planName: { color: colors.text, fontSize: 11, fontWeight: '600' },
  planNameActive: { color: colors.primaryForeground },
  planPrice: { color: colors.text, fontSize: 12, fontWeight: '700', marginTop: 5 },
  planMeta: { color: colors.muted, fontSize: 9, marginTop: 4 },
  input: { height: 47, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 13, color: colors.text, fontSize: 13 },
  meterTypes: { flexDirection: 'row', gap: 8 },
  meterOption: { paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 9 },
  meterOptionActive: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  meterText: { color: colors.muted, fontSize: 11, textTransform: 'capitalize' },
  meterTextActive: { color: colors.primaryForeground, fontWeight: '600' },
  secondaryButton: { height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.primarySoft },
  secondaryText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
  purchaseSummary: { paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  summaryPrice: { color: colors.text, fontSize: 14, fontWeight: '700' },
  purchaseButton: { minHeight: 46, borderRadius: 13, backgroundColor: colors.primary, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  purchaseButtonText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  buttonDisabled: { opacity: 0.55 },
  catalogError: { paddingVertical: 12, gap: 8 },
  catalogEmpty: { width: 260, paddingVertical: 8, gap: 8 },
  errorText: { color: colors.danger, fontSize: 11, lineHeight: 16 },
  retryText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  activityCard: { gap: 8 },
  transaction: { minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 15, backgroundColor: colors.card, paddingHorizontal: 12 },
  transactionIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  inboundIcon: { backgroundColor: colors.brandSurfaceSecondary },
  outboundIcon: { backgroundColor: colors.dangerSoft },
  transactionText: { flex: 1, gap: 3 },
  transactionTitle: { color: colors.text, fontSize: 12, fontWeight: '600' },
  transactionDate: { color: colors.muted, fontSize: 9 },
  transactionStatus: { fontSize: 9, fontWeight: '600', textTransform: 'capitalize' },
  transactionStatusSucceededLight: { alignSelf: 'flex-start', color: colors.primary, backgroundColor: colors.brandSurfaceSecondary, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  transactionTrailing: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  transactionAmount: { color: colors.text, fontSize: 11, fontWeight: '700' },
  credit: { color: colors.success },
  debit: { color: colors.danger },
  pendingAmount: { color: colors.warning },
  noActivity: { paddingVertical: 20, color: colors.muted, fontSize: 12, textAlign: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 30 },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modalSheet: { padding: 18, paddingBottom: 28, gap: 12, backgroundColor: colors.surfaceElevated, borderTopLeftRadius: 25, borderTopRightRadius: 25 },
  sheetHandle: { width: 38, height: 4, borderRadius: 3, backgroundColor: colors.border, alignSelf: 'center', marginBottom: 2 },
  close: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.card },
  topupHint: { color: colors.muted, fontSize: 10, marginTop: -7 },
});
