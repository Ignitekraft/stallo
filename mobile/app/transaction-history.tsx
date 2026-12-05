import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppBackButton, AppIcon as Ionicons } from '../src/AppIcon';
import { useRouter } from 'expo-router';
import { useAuth } from '../src/auth';
import { LoadingState } from '../src/LoadingState';
import { TransactionSuccessModal, type TransactionReceipt } from '../src/TransactionSuccessModal';
import { supabase } from '../src/supabase';
import { getNativeWorkspace } from '../src/workspace';
import { colors, useIconTileColors } from '../src/theme';
import { walletTransactionReceipt, walletTransactionTitle, type WalletTransaction } from '../src/walletTransactions';
import { AppText as Text } from '../src/Typography';
import { friendlyErrorMessage } from '../src/errorHandling';

type TimeFilter = 'ALL' | 'TODAY' | '7D' | '30D' | '90D';
type TypeFilter = 'ALL' | 'TOP_UP' | 'AIRTIME' | 'DATA' | 'CABLE_TV' | 'ELECTRICITY' | 'REVERSAL';
type StatusFilter = 'ALL' | 'SUCCEEDED' | 'IN_PROGRESS' | 'FAILED';

const pageSize = 30;
const transactionFields = 'id,client_reference,entry_type,service,direction,status,amount_kobo,balance_after_kobo,provider_reference,payment_method,recipient,created_at,completed_at';
const timeFilters: { key: TimeFilter; label: string }[] = [
  { key: 'ALL', label: 'All time' },
  { key: 'TODAY', label: 'Today' },
  { key: '7D', label: '7 days' },
  { key: '30D', label: '30 days' },
  { key: '90D', label: '90 days' },
];
const typeFilters: { key: TypeFilter; label: string }[] = [
  { key: 'ALL', label: 'All types' },
  { key: 'TOP_UP', label: 'Top-ups' },
  { key: 'AIRTIME', label: 'Airtime' },
  { key: 'DATA', label: 'Data' },
  { key: 'CABLE_TV', label: 'Cable TV' },
  { key: 'ELECTRICITY', label: 'Electricity' },
  { key: 'REVERSAL', label: 'Reversals' },
];
const statusFilters: { key: StatusFilter; label: string }[] = [
  { key: 'ALL', label: 'All statuses' },
  { key: 'SUCCEEDED', label: 'Succeeded' },
  { key: 'IN_PROGRESS', label: 'In progress' },
  { key: 'FAILED', label: 'Failed' },
];

function rangeStart(filter: TimeFilter) {
  const date = new Date();
  if (filter === 'TODAY') {
    date.setHours(0, 0, 0, 0);
    return date.toISOString();
  }
  const days = filter === '7D' ? 7 : filter === '30D' ? 30 : filter === '90D' ? 90 : null;
  return days ? new Date(date.getTime() - days * 24 * 60 * 60 * 1000).toISOString() : null;
}

function transactionStatusColor(status: string) {
  if (status === 'SUCCEEDED') return colors.success;
  if (status === 'FAILED') return colors.danger;
  return colors.warning;
}

export default function TransactionHistoryScreen() {
  const iconTileColors = useIconTileColors();
  const router = useRouter();
  const { user } = useAuth();
  const isDark = useColorScheme() === 'dark';
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [businessName, setBusinessName] = useState('Stallo');
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('ALL');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<TransactionReceipt | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const loadingMoreRef = useRef(false);
  const queryKey = `${organizationId ?? ''}:${timeFilter}:${typeFilter}:${statusFilter}:${reloadKey}`;
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;

  useEffect(() => {
    if (!user?.id) {
      setOrganizationId(null);
      setLoading(false);
      return;
    }

    let active = true;
    const loadWorkspace = async () => {
      try {
        const workspace = await getNativeWorkspace(user.id);
        if (!active) return;
        setOrganizationId(workspace.organizationId);
        setBusinessName(workspace.organizationName || 'Stallo');
      } catch (error) {
        console.error('Could not load transaction history workspace:', error);
        if (active) {
          setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load your workspace. Pull down to try again.'));
          setLoading(false);
        }
      }
    };
    void loadWorkspace();
    return () => { active = false; };
  }, [user?.id]);

  const fetchPage = useCallback(async (offset: number) => {
    if (!organizationId) return [];
    let query = supabase
      .from('wallet_transactions')
      .select(transactionFields)
      .eq('organization_id', organizationId);

    const start = rangeStart(timeFilter);
    if (start) query = query.gte('created_at', start);
    if (typeFilter === 'TOP_UP' || typeFilter === 'REVERSAL') {
      query = query.eq('entry_type', typeFilter);
    } else if (typeFilter !== 'ALL') {
      query = query.eq('service', typeFilter);
    }
    if (statusFilter === 'IN_PROGRESS') {
      query = query.in('status', ['PENDING', 'PROCESSING']);
    } else if (statusFilter !== 'ALL') {
      query = query.eq('status', statusFilter);
    }

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    return (data ?? []) as WalletTransaction[];
  }, [organizationId, statusFilter, timeFilter, typeFilter]);

  useEffect(() => {
    if (!organizationId) {
      setLoading(false);
      setTransactions([]);
      return;
    }

    let active = true;
    const requestKey = queryKey;
    loadingMoreRef.current = false;
    setLoading(true);
    setLoadingMore(false);
    setErrorMessage(null);
    setTransactions([]);
    setNextOffset(0);
    setHasMore(false);

    const loadFirstPage = async () => {
      try {
        const firstPage = await fetchPage(0);
        if (!active || queryKeyRef.current !== requestKey) return;
        setTransactions(firstPage);
        setNextOffset(firstPage.length);
        setHasMore(firstPage.length === pageSize);
      } catch (error) {
        console.error('Could not load wallet transaction history:', error);
        if (active && queryKeyRef.current === requestKey) {
          setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load your transactions. Pull down to try again.'));
        }
      } finally {
        if (active && queryKeyRef.current === requestKey) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void loadFirstPage();
    return () => { active = false; };
  }, [fetchPage, queryKey]);

  const loadMore = async () => {
    if (!hasMore || loading || loadingMoreRef.current || !organizationId) return;
    const requestKey = queryKey;
    const offset = nextOffset;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const nextPage = await fetchPage(offset);
      if (queryKeyRef.current !== requestKey) return;
      setTransactions((current) => [...current, ...nextPage]);
      setNextOffset(offset + nextPage.length);
      setHasMore(nextPage.length === pageSize);
    } catch (error) {
      console.error('Could not load more wallet transactions:', error);
      if (queryKeyRef.current === requestKey) {
        setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load more transactions. Please try again.'));
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  const selectReceipt = (transaction: WalletTransaction) => {
    setReceipt(walletTransactionReceipt(transaction, businessName));
  };

  const renderFilter = <Key extends string>(
    label: string,
    options: { key: Key; label: string }[],
    selected: Key,
    onSelect: (value: Key) => void,
  ) => (
    <View style={styles.filterGroup}>
      <Text style={styles.filterLabel}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterOptions}>
        {options.map((option) => (
          <Pressable
            key={option.key}
            accessibilityRole="button"
            accessibilityState={{ selected: selected === option.key }}
            onPress={() => onSelect(option.key)}
            style={[styles.filterChip, selected === option.key && styles.filterChipActive]}
          >
            <Text style={[styles.filterText, selected === option.key && styles.filterTextActive]}>{option.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Back to wallet" onPress={() => router.back()} hitSlop={8} style={styles.backButton} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Transaction history</Text>
          <Text style={styles.subtitle}>All wallet activity</Text>
        </View>
      </View>

      <View style={styles.filters}>
        {renderFilter('Time period', timeFilters, timeFilter, setTimeFilter)}
        {renderFilter('Transaction type', typeFilters, typeFilter, setTypeFilter)}
        {renderFilter('Status', statusFilters, statusFilter, setStatusFilter)}
      </View>

      <FlatList
        data={transactions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              setReloadKey((value) => value + 1);
            }}
            tintColor={colors.primaryForeground}
          />
        }
        onEndReached={() => { void loadMore(); }}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={loading
          ? <LoadingState label="Loading transactions" variant="list" itemType="order" count={5} />
          : errorMessage
            ? (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>History unavailable</Text>
                <Text style={styles.emptyCopy}>{errorMessage}</Text>
                <Pressable style={styles.retry} onPress={() => setReloadKey((value) => value + 1)}>
                  <Text style={styles.retryText}>Try again</Text>
                </Pressable>
              </View>
            )
            : (
              <View style={styles.empty}>
                <Ionicons name="receipt-outline" size={26} color={colors.muted} />
                <Text style={styles.emptyTitle}>No transactions found</Text>
                <Text style={styles.emptyCopy}>Try changing your filters or check again later.</Text>
              </View>
            )
        }
        ListFooterComponent={loadingMore
          ? <ActivityIndicator color={colors.primaryForeground} style={styles.loadingMore} />
          : errorMessage && transactions.length > 0
            ? <Text style={styles.footerError}>{errorMessage}</Text>
            : null}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`View ${walletTransactionTitle(item)} receipt`}
            onPress={() => selectReceipt(item)}
            style={[styles.transaction, !isDark && styles.lightCardBorder]}
          >
            <View style={[styles.transactionIcon, item.direction === 'CREDIT' ? styles.inboundIcon : styles.outboundIcon, item.direction === 'DEBIT' && { backgroundColor: iconTileColors.background(colors.dangerSoft) }]}>
              <Ionicons
                name={item.direction === 'CREDIT' ? 'arrow-down' : 'arrow-up'}
                size={17}
                color={iconTileColors.foreground(item.direction === 'CREDIT' ? colors.primary : colors.danger)}
              />
            </View>
            <View style={styles.transactionCopy}>
              <Text style={styles.transactionTitle}>{walletTransactionTitle(item)}</Text>
              <Text style={styles.transactionDate}>{new Date(item.created_at).toLocaleString()}</Text>
              <Text style={[styles.status, { color: transactionStatusColor(item.status) }, item.status === 'SUCCEEDED' && !isDark && styles.statusSucceededLight]}>{item.status.toLowerCase()}</Text>
            </View>
            <View style={styles.transactionTrailing}>
              <Text style={[styles.amount, item.direction === 'CREDIT' ? styles.credit : styles.debit]}>
                {item.direction === 'CREDIT' ? '+' : '-'}₦{(Number(item.amount_kobo || 0) / 100).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.muted} />
            </View>
          </Pressable>
        )}
      />
      <TransactionSuccessModal receipt={receipt} onClose={() => setReceipt(null)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 57, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  backButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  filters: { gap: 11, paddingTop: 12, paddingBottom: 10 },
  filterGroup: { gap: 6 },
  filterLabel: { color: colors.muted, fontSize: 10, fontWeight: '600', paddingHorizontal: 16 },
  filterOptions: { gap: 7, paddingHorizontal: 16 },
  filterChip: { minHeight: 32, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 11, backgroundColor: colors.card, paddingHorizontal: 11 },
  filterChipActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  filterText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  filterTextActive: { color: colors.primaryForeground },
  list: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 24 },
  transaction: { minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 15, backgroundColor: colors.card, paddingHorizontal: 12, marginBottom: 8 },
  lightCardBorder: { borderColor: 'rgba(0, 0, 0, 0.072)' },
  transactionIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  transactionCopy: { flex: 1, gap: 3 },
  transactionTitle: { color: colors.text, fontSize: 12, fontWeight: '600' },
  transactionDate: { color: colors.muted, fontSize: 9 },
  status: { fontSize: 9, fontWeight: '600', textTransform: 'capitalize' },
  inboundIcon: { backgroundColor: colors.brandSurfaceSecondary },
  outboundIcon: { backgroundColor: colors.dangerSoft },
  statusSucceededLight: { alignSelf: 'flex-start', color: colors.primary, backgroundColor: colors.brandSurfaceSecondary, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, overflow: 'hidden' },
  transactionTrailing: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  amount: { fontSize: 11, fontWeight: '700' },
  credit: { color: colors.success },
  debit: { color: colors.danger },
  empty: { flex: 1, minHeight: 210, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  emptyTitle: { color: colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  emptyCopy: { color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: 'center' },
  retry: { minHeight: 38, justifyContent: 'center', marginTop: 6, borderRadius: 11, backgroundColor: colors.primary, paddingHorizontal: 16 },
  retryText: { color: colors.onPrimary, fontSize: 11, fontWeight: '700' },
  loadingMore: { paddingVertical: 18 },
  footerError: { color: colors.danger, fontSize: 11, textAlign: 'center', paddingVertical: 14 },
});
