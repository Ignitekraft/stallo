import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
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

type VelocityRow = {
  product_id: string;
  sku: string;
  name: string;
  category: string | null;
  cost_price: number;
  total_stock: number;
  last_movement_at: string | null;
  days_since_movement: number | null;
};

const PRESETS = [30, 60, 90, 180, 365];
const PAGE_SIZE = 1000;

export default function DeadStockScreen() {
  const { user } = useAuth();
  const [rows, setRows] = useState<VelocityRow[]>([]);
  const [currency, setCurrency] = useState('₦');
  const [days, setDays] = useState(30);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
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
      setCurrency(workspace.currency);
      const loaded: VelocityRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('product_velocity')
          .select('product_id,sku,name,category,cost_price,total_stock,last_movement_at,days_since_movement')
          .order('name')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as VelocityRow[];
        loaded.push(...page);
        if (page.length < PAGE_SIZE) break;
      }
      setRows(loaded);
    } catch (error) {
      console.error('Could not load dead-stock data:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load slow-moving stock. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const deadStock = useMemo(() => rows
    .filter((row) => Number(row.total_stock) > 0 && (row.days_since_movement === null || Number(row.days_since_movement) >= days))
    .sort((a, b) => (b.days_since_movement ?? 9999) - (a.days_since_movement ?? 9999)), [days, rows]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? deadStock.filter((row) => `${row.name} ${row.sku} ${row.category ?? ''}`.toLowerCase().includes(term)) : deadStock;
  }, [deadStock, query]);
  const tiedCapital = deadStock.reduce((sum, row) => sum + Number(row.cost_price || 0) * Number(row.total_stock || 0), 0);
  const totalUnits = deadStock.reduce((sum, row) => sum + Number(row.total_stock || 0), 0);
  const neverMoved = deadStock.filter((row) => row.days_since_movement === null).length;
  const formatAmount = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const renderRow = ({ item }: { item: VelocityRow }) => {
    const capital = Number(item.cost_price || 0) * Number(item.total_stock || 0);
    return (
      <View style={styles.row}>
        <View style={styles.rowCopy}>
          <Text style={styles.name}>{item.name}</Text>
          <Text style={styles.meta}>{item.sku || 'No SKU'} · {item.category || 'Uncategorized'}</Text>
          <Text style={styles.idle}>{item.days_since_movement === null ? 'Never moved' : `No movement for ${item.days_since_movement} days`}</Text>
        </View>
        <View style={styles.rowNumbers}>
          <Text style={styles.stock}>{Number(item.total_stock || 0)} units</Text>
          <Text style={styles.capital}>{formatAmount(capital)} tied up</Text>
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
          <Text style={styles.title}>Dead stock</Text>
          <Text style={styles.subtitle}>Find idle inventory and tied-up capital</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh dead-stock analysis" disabled={loading} onPress={() => { setRefreshing(true); void load(); }} style={styles.refresh}>
          <Ionicons name="refresh" size={19} color={colors.primaryForeground} />
        </Pressable>
      </View>
      {errorMessage ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorMessage}</Text>
          <Pressable onPress={() => { setRefreshing(true); void load(); }}><Text style={styles.retry}>Try again</Text></Pressable>
        </View>
      ) : null}
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={17} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search product or SKU" style={styles.search} />
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(row) => row.product_id}
        renderItem={renderRow}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
        ListHeaderComponent={
          <View style={styles.summary}>
            <View style={styles.metrics}>
              <Metric label="Products to review" value={String(deadStock.length)} />
              <Metric label="Capital tied up" value={formatAmount(tiedCapital)} />
              <Metric label="Idle units" value={totalUnits.toLocaleString()} />
            </View>
            <Text style={styles.thresholdLabel}>No movement for at least</Text>
            <View style={styles.presets}>
              {PRESETS.map((preset) => (
                <Pressable key={preset} accessibilityRole="button" accessibilityState={{ selected: days === preset }} onPress={() => setDays(preset)} style={[styles.preset, days === preset && styles.presetActive]}>
                  <Text style={[styles.presetText, days === preset && styles.presetTextActive]}>{preset}d</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.historyMeta}>
              <Text style={styles.subtle}>{neverMoved} never moved · {deadStock.length - neverMoved} with movement history</Text>
              <Text style={styles.subtle}>{filtered.length} shown</Text>
            </View>
          </View>
        }
        ListEmptyComponent={
          loading ? <LoadingState label="Loading inventory movement" variant="list" itemType="product" count={5} /> :
            <View style={styles.empty}>
              <View style={styles.emptyIcon}><Ionicons name="cube-outline" size={22} color={colors.success} /></View>
              <Text style={styles.emptyTitle}>{deadStock.length ? 'No products match this search' : 'Your inventory is moving'}</Text>
              <Text style={styles.emptyText}>{deadStock.length ? 'Try another product name or SKU.' : `No in-stock products have been idle for ${days} days or more.`}</Text>
            </View>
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
  errorBanner: { marginHorizontal: 14, marginTop: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  errorText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  retry: { marginTop: 8, color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  searchWrap: { height: 48, marginHorizontal: 14, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 20, flexGrow: 1 },
  summary: { paddingTop: 12, paddingBottom: 10 },
  metrics: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, minHeight: 68, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricLabel: { color: colors.muted, fontSize: 10 },
  metricValue: { marginTop: 6, color: colors.text, fontSize: 15, fontWeight: '700' },
  thresholdLabel: { marginTop: 16, color: colors.text, fontSize: 12, fontWeight: '600' },
  presets: { flexDirection: 'row', gap: 7, marginTop: 8 },
  preset: { minWidth: 46, height: 34, paddingHorizontal: 10, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  presetActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  presetText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  presetTextActive: { color: colors.onPrimary },
  historyMeta: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  subtle: { color: colors.muted, fontSize: 10 },
  row: { minHeight: 78, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowCopy: { flex: 1 },
  name: { color: colors.text, fontSize: 14, fontWeight: '600' },
  meta: { marginTop: 3, color: colors.muted, fontSize: 10 },
  idle: { marginTop: 6, color: colors.primaryForeground, fontSize: 11, fontWeight: '600' },
  rowNumbers: { alignItems: 'flex-end' },
  stock: { color: colors.text, fontSize: 13, fontWeight: '700' },
  capital: { marginTop: 4, color: colors.muted, fontSize: 10 },
  empty: { alignItems: 'center', paddingHorizontal: 26, paddingVertical: 38 },
  emptyIcon: { width: 46, height: 46, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.successSoft },
  emptyTitle: { marginTop: 12, color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  emptyText: { marginTop: 6, color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
});
