import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppIcon as Ionicons } from '../../src/AppIcon';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { LoadingState } from '../../src/LoadingState';
import { useAuth } from '../../src/auth';
import { colors } from '../../src/theme';
import { supabase } from '../../src/supabase';
import { getNativeWorkspace } from '../../src/workspace';
import { friendlyErrorMessage } from '../../src/errorHandling';

type Product = { sku: string | null; name: string };
type PriceChange = {
  id: string;
  created_at: string;
  old_price: number;
  new_price: number;
  old_cost: number | null;
  new_cost: number | null;
  reason: string | null;
  product: Product | Product[] | null;
};

const PAGE_SIZE = 1000;

function relatedProduct(row: PriceChange): Product | null {
  return Array.isArray(row.product) ? row.product[0] ?? null : row.product;
}

export default function PriceHistoryScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [rows, setRows] = useState<PriceChange[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMessage(null);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency);
      if (!workspace.organizationId) {
        setRows([]);
        return;
      }

      const loaded: PriceChange[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('price_history')
          .select('id,created_at,old_price,new_price,old_cost,new_cost,reason,product:products(sku,name)')
          .eq('organization_id', workspace.organizationId)
          .order('created_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as PriceChange[];
        loaded.push(...page);
        if (page.length < PAGE_SIZE) break;
      }
      setRows(loaded);
    } catch (error) {
      console.error('Could not load price history:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load price history. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => {
      const product = relatedProduct(row);
      return `${product?.name ?? ''} ${product?.sku ?? ''} ${row.reason ?? ''}`.toLowerCase().includes(term);
    });
  }, [query, rows]);

  const increases = rows.filter((row) => Number(row.new_price) > Number(row.old_price)).length;
  const decreases = rows.filter((row) => Number(row.new_price) < Number(row.old_price)).length;
  const costUpdates = rows.filter((row) => row.old_cost !== row.new_cost && (row.old_cost !== null || row.new_cost !== null)).length;
  const netChange = rows.reduce((sum, row) => sum + Number(row.new_price) - Number(row.old_price), 0);
  const formatAmount = (value: number | null) => value === null ? '—' : `${currency}${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const resetHistory = async () => {
    if (!organizationId) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.from('price_history')
        .delete()
        .eq('organization_id', organizationId)
        .select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('No price history records were deleted. Refresh and try again.');
      setRows([]);
      Alert.alert('History cleared', `${data.length} price-change record${data.length === 1 ? '' : 's'} deleted. Product prices were not changed.`);
    } catch (error) {
      console.error('Could not clear price history:', error);
      Alert.alert('Could not clear history', friendlyErrorMessage(error, 'We couldn’t clear price history. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const confirmReset = () => {
    if (!rows.length) return;
    Alert.alert(
      'Delete price history?',
      `This permanently deletes all ${rows.length} loaded price-change records for this workspace. Current product prices will not change.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete history', style: 'destructive', onPress: () => { void resetHistory(); } },
      ],
    );
  };

  const renderRow = ({ item }: { item: PriceChange }) => {
    const product = relatedProduct(item);
    const delta = Number(item.new_price) - Number(item.old_price);
    return (
      <View style={styles.row}>
        <View style={styles.rowHeading}>
          <View style={styles.rowCopy}>
            <Text style={styles.name}>{product?.name ?? 'Deleted product'}</Text>
            <Text style={styles.meta}>{product?.sku ?? 'SKU unavailable'} · {new Date(item.created_at).toLocaleDateString()}</Text>
          </View>
          <Text style={[styles.delta, delta > 0 ? styles.increase : delta < 0 ? styles.decrease : styles.unchanged]}>
            {delta > 0 ? '+' : ''}{formatAmount(delta)}
          </Text>
        </View>
        <Text style={styles.reason}>{item.reason || 'No reason provided'}</Text>
        <View style={styles.values}>
          <Text style={styles.valueLabel}>Price {formatAmount(Number(item.old_price))} → {formatAmount(Number(item.new_price))}</Text>
          <Text style={styles.valueLabel}>Cost {formatAmount(item.old_cost)} → {formatAmount(item.new_cost)}</Text>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Price history</Text>
          <Text style={styles.subtitle}>Product price and cost changes</Text>
        </View>
        {rows.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear price history" disabled={busy} onPress={confirmReset} style={[styles.deleteButton, busy && styles.disabled]}>
            <Ionicons name="trash-outline" size={18} color={colors.danger} />
          </Pressable>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh price history" disabled={loading} onPress={() => { setRefreshing(true); void load(); }} style={styles.refresh}>
            <Ionicons name="refresh" size={19} color={colors.primaryForeground} />
          </Pressable>
        )}
      </View>
      {errorMessage ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorMessage}</Text>
          <Pressable onPress={() => { setRefreshing(true); void load(); }}><Text style={styles.retry}>Try again</Text></Pressable>
        </View>
      ) : null}
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={17} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search product, SKU, or reason" style={styles.search} />
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(row) => row.id}
        renderItem={renderRow}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
        ListHeaderComponent={
          <View style={styles.metrics}>
            <Metric label="Changes" value={String(rows.length)} />
            <Metric label="Price increases" value={String(increases)} />
            <Metric label="Price decreases" value={String(decreases)} />
            <Metric label="Net price change" value={formatAmount(netChange)} />
            <Text style={styles.costUpdates}>{costUpdates} cost updates · {filtered.length} shown</Text>
          </View>
        }
        ListEmptyComponent={
          loading ? <LoadingState label="Loading price history" variant="list" itemType="workspace" count={5} /> :
            <Text style={styles.empty}>{errorMessage ? 'Price history could not be loaded.' : rows.length ? 'No changes match this search.' : 'Product price and cost changes will appear here.'}</Text>
        }
      />
    </SafeAreaView>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text numberOfLines={1} style={styles.metricValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.backgroundSecondary },
  headerCopy: { flex: 1, marginLeft: 12 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  refresh: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  deleteButton: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.dangerSoft },
  disabled: { opacity: 0.45 },
  errorBanner: { marginHorizontal: 14, marginTop: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  errorText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  retry: { marginTop: 8, color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  searchWrap: { height: 48, marginHorizontal: 14, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 20, flexGrow: 1 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 12, paddingBottom: 10 },
  metric: { minWidth: '47%', flexGrow: 1, minHeight: 68, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricLabel: { color: colors.muted, fontSize: 10 },
  metricValue: { marginTop: 6, color: colors.text, fontSize: 16, fontWeight: '700' },
  costUpdates: { width: '100%', color: colors.muted, fontSize: 10 },
  row: { paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowCopy: { flex: 1 },
  name: { color: colors.text, fontSize: 14, fontWeight: '600' },
  meta: { marginTop: 4, color: colors.muted, fontSize: 10 },
  delta: { fontSize: 12, fontWeight: '700' },
  increase: { color: colors.success },
  decrease: { color: colors.danger },
  unchanged: { color: colors.muted },
  reason: { marginTop: 8, color: colors.text, fontSize: 12 },
  values: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 },
  valueLabel: { flex: 1, color: colors.muted, fontSize: 10 },
  empty: { paddingVertical: 28, color: colors.muted, fontSize: 13, textAlign: 'center' },
});
