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

type Product = { id: string; sku: string | null; name: string };
type StockTakeLine = Product & { systemCount: number; physicalCount: string };
type InventoryRow = { product_id: string; current_stock: number };

const PAGE_SIZE = 1000;

export default function StockTakeScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [branchName, setBranchName] = useState('__ALL__');
  const [rows, setRows] = useState<StockTakeLine[]>([]);
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('Physical count');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const load = useCallback(async (preservedCounts: Record<string, string> = {}) => {
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMessage(null);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setBranchName(workspace.branchName);
      if (!workspace.organizationId || workspace.branchName === '__ALL__') {
        setRows([]);
        return;
      }

      const products: Product[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('products')
          .select('id,sku,name')
          .eq('organization_id', workspace.organizationId)
          .order('name')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as Product[];
        products.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const inventory: InventoryRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('inventory')
          .select('product_id,current_stock')
          .eq('organization_id', workspace.organizationId)
          .eq('branch_name', workspace.branchName)
          .order('product_id')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as InventoryRow[];
        inventory.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const stockByProduct = new Map(inventory.map((item) => [item.product_id, Number(item.current_stock) || 0]));
      setRows(products.map((product) => ({
        ...product,
        systemCount: stockByProduct.get(product.id) ?? 0,
        physicalCount: preservedCounts[product.id] ?? '',
      })));
    } catch (error) {
      console.error('Could not load stock-take data:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load this branch’s inventory. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filteredRows = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => `${row.name} ${row.sku ?? ''}`.toLowerCase().includes(term));
  }, [query, rows]);

  const counted = rows.filter((row) => row.physicalCount !== '').length;
  const matched = rows.filter((row) => row.physicalCount !== '' && Number(row.physicalCount) === row.systemCount).length;
  const variances = rows.filter((row) => row.physicalCount !== '' && Number(row.physicalCount) !== row.systemCount);
  const progress = rows.length ? Math.round((counted / rows.length) * 100) : 0;
  const canCount = Boolean(organizationId) && branchName !== '__ALL__';

  const updatePhysicalCount = (productId: string, value: string) => {
    if (value !== '' && !/^\d+$/.test(value)) return;
    setRows((current) => current.map((row) => row.id === productId ? { ...row, physicalCount: value } : row));
  };

  const applyVariances = async () => {
    if (!canCount || !variances.length) return;
    if (!reason.trim()) {
      Alert.alert('Add a reason', 'Enter why these stock differences are being applied.');
      return;
    }
    setBusy(true);
    const failures: { row: StockTakeLine; message: string }[] = [];
    let applied = 0;
    try {
      for (const row of variances) {
        const { error } = await supabase.rpc('perform_stock_take', {
          _product_id: row.id,
          _branch_name: branchName,
          _physical_count: Number(row.physicalCount),
          _reason: reason.trim(),
        });
        if (error) failures.push({ row, message: friendlyErrorMessage(error, 'Adjustment failed.') });
        else applied += 1;
      }

      const preservedCounts = Object.fromEntries(failures.map(({ row }) => [row.id, row.physicalCount]));
      await load(preservedCounts);
      if (failures.length) {
        const details = failures.slice(0, 3).map(({ row, message }) => `${row.name}: ${message}`).join('\n');
        const more = failures.length > 3 ? `\nAnd ${failures.length - 3} more item(s).` : '';
        Alert.alert(
          applied ? 'Stock take partly applied' : 'No adjustments applied',
          `${applied} applied, ${failures.length} failed.${details ? `\n${details}` : ''}${more}\nFailed counts remain in the sheet.`,
        );
      } else {
        Alert.alert('Stock take complete', `${applied} stock adjustment${applied === 1 ? '' : 's'} applied.`);
      }
    } catch (error) {
      console.error('Could not apply stock-take adjustments:', error);
      Alert.alert('Stock take failed', friendlyErrorMessage(error, 'We couldn’t apply the stock differences. Your counts are still in the sheet.'));
    } finally {
      setBusy(false);
    }
  };

  const renderRow = ({ item }: { item: StockTakeLine }) => {
    const physical = item.physicalCount === '' ? null : Number(item.physicalCount);
    const variance = physical === null ? null : physical - item.systemCount;
    return (
      <View style={styles.productRow}>
        <View style={styles.productCopy}>
          <Text style={styles.productName}>{item.name}</Text>
          <Text style={styles.productMeta}>{item.sku || 'No SKU'} · System: {item.systemCount}</Text>
        </View>
        <View style={styles.countColumn}>
          <TextInput
            accessibilityLabel={`Physical count for ${item.name}`}
            editable={!busy}
            keyboardType="number-pad"
            value={item.physicalCount}
            onChangeText={(value) => updatePhysicalCount(item.id, value)}
            placeholder="Count"
            style={styles.countInput}
          />
          {variance !== null && (
            <Text style={[styles.variance, variance === 0 ? styles.matched : variance > 0 ? styles.positive : styles.negative]}>
              {variance === 0 ? 'Match' : `${variance > 0 ? '+' : ''}${variance}`}
            </Text>
          )}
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
          <Text style={styles.title}>Stock take</Text>
          <Text style={styles.subtitle}>{branchName === '__ALL__' ? 'Branch required' : branchName}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh inventory" disabled={loading || busy} onPress={() => { setRefreshing(true); void load(); }} style={styles.refresh}>
          <Ionicons name="refresh" size={19} color={colors.primaryForeground} />
        </Pressable>
      </View>

      {!canCount ? (
        <View style={styles.branchNotice}>
          <View style={styles.noticeIcon}><Ionicons name="business-outline" size={22} color={colors.primaryForeground} /></View>
          <Text style={styles.noticeTitle}>A branch is required</Text>
          <Text style={styles.noticeText}>Create a business branch before reconciling physical stock. Stock counts are applied to one branch at a time.</Text>
        </View>
      ) : (
        <>
          {errorMessage ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{errorMessage}</Text>
              <Pressable onPress={() => { setRefreshing(true); void load(); }}><Text style={styles.retryText}>Try again</Text></Pressable>
            </View>
          ) : null}
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={17} color={colors.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Find product or SKU" style={styles.search} />
          </View>
          <FlatList
            data={filteredRows}
            keyExtractor={(row) => row.id}
            renderItem={renderRow}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
            ListHeaderComponent={
              <View style={styles.overview}>
                <View style={styles.metrics}>
                  <Metric label="Products" value={String(rows.length)} />
                  <Metric label="Counted" value={`${counted}/${rows.length}`} />
                  <Metric label="Variances" value={String(variances.length)} emphasis />
                </View>
                <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progress}%` }]} /></View>
                <Text style={styles.progressLabel}>{progress}% counted · leave a count blank to skip</Text>
                <Text style={styles.reasonLabel}>Reason for differences</Text>
                <TextInput value={reason} onChangeText={setReason} placeholder="e.g. Monthly physical count" style={styles.reasonInput} />
                <Text style={styles.hint}>Applying a difference records an auditable stock adjustment.</Text>
                <Text style={styles.sheetTitle}>Count sheet</Text>
              </View>
            }
            ListEmptyComponent={
              loading ? <LoadingState label="Loading branch inventory" variant="list" itemType="product" count={5} /> :
                <Text style={styles.empty}>{errorMessage ? 'Inventory could not be loaded.' : 'No products match this search.'}</Text>
            }
          />
          <View style={styles.footer}>
            <Text style={styles.footerText}>{variances.length} variance{variances.length === 1 ? '' : 's'} to apply</Text>
            <Pressable accessibilityRole="button" disabled={busy || loading || !variances.length} onPress={applyVariances} style={[styles.applyButton, (busy || loading || !variances.length) && styles.disabled]}>
              <Ionicons name="checkmark" size={18} color={colors.onPrimary} />
              <Text style={styles.applyText}>{busy ? 'Applying…' : `Apply ${variances.length} adjustment${variances.length === 1 ? '' : 's'}`}</Text>
            </Pressable>
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

function Metric({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <View style={[styles.metric, emphasis && styles.metricEmphasis]}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.backgroundSecondary },
  headerCopy: { flex: 1, marginLeft: 12 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 3 },
  refresh: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  branchNotice: { flex: 1, padding: 28, alignItems: 'center', justifyContent: 'center' },
  noticeIcon: { width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  noticeTitle: { marginTop: 16, color: colors.text, fontSize: 18, fontWeight: '700' },
  noticeText: { maxWidth: 340, marginTop: 8, color: colors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  errorBanner: { marginHorizontal: 14, marginTop: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  errorText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  retryText: { marginTop: 8, color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  searchWrap: { height: 48, marginHorizontal: 14, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 16, flexGrow: 1 },
  overview: { paddingTop: 12, paddingBottom: 10 },
  metrics: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, minHeight: 68, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricEmphasis: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  metricLabel: { color: colors.muted, fontSize: 11 },
  metricValue: { marginTop: 6, color: colors.text, fontSize: 18, fontWeight: '700' },
  progressTrack: { height: 7, marginTop: 14, overflow: 'hidden', borderRadius: 4, backgroundColor: colors.backgroundSecondary },
  progressFill: { height: 7, borderRadius: 4, backgroundColor: colors.primary },
  progressLabel: { marginTop: 6, color: colors.muted, fontSize: 11 },
  reasonLabel: { marginTop: 16, color: colors.text, fontSize: 13, fontWeight: '600' },
  reasonInput: { height: 44, marginTop: 7, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 14 },
  hint: { marginTop: 5, color: colors.muted, fontSize: 11, lineHeight: 16 },
  sheetTitle: { marginTop: 18, marginBottom: 6, color: colors.text, fontSize: 16, fontWeight: '700' },
  productRow: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  productCopy: { flex: 1 },
  productName: { color: colors.text, fontSize: 14, fontWeight: '600' },
  productMeta: { marginTop: 4, color: colors.muted, fontSize: 11 },
  countColumn: { width: 82, alignItems: 'flex-end' },
  countInput: { width: 76, height: 38, paddingHorizontal: 8, borderRadius: 11, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 14, textAlign: 'center' },
  variance: { marginTop: 3, fontSize: 10, fontWeight: '700' },
  matched: { color: colors.success },
  positive: { color: colors.primaryForeground },
  negative: { color: colors.danger },
  empty: { paddingVertical: 24, color: colors.muted, fontSize: 13, textAlign: 'center' },
  footer: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card },
  footerText: { marginBottom: 8, color: colors.muted, fontSize: 12 },
  applyButton: { height: 48, borderRadius: 14, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  applyText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
  disabled: { opacity: 0.45 },
});
