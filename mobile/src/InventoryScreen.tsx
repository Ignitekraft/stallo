import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { LoadingState } from './LoadingState';
import { useAuth } from './auth';
import { hasNativePermission } from './access';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { getNativeWorkspace } from './workspace';
import { friendlyErrorMessage } from './errorHandling';
import { shareCsv } from './shareCsv';

type Branch = { branch_name: string };
type Product = {
  id: string;
  sku: string | null;
  name: string;
  category: string | null;
  cost_price: number | null;
  currency: string | null;
};
type InventoryRecord = {
  product_id: string;
  branch_name: string;
  current_stock: number;
  reorder_point: number | null;
};
type InventoryRow = Product & {
  stock: number;
  reorderPoint: number;
  branchCount: number;
  unitCost: number | null;
  estimatedValue: number | null;
};
type StockFilter = 'ALL' | 'LOW' | 'OUT';
type AccessState = 'checking' | 'allowed' | 'denied';

const PAGE_SIZE = 1000;
const ALL_BRANCHES = '__ALL__';

function formatAmount(value: number, currency: string) {
  if (/^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return `${currency}${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function stockStatus(row: Pick<InventoryRow, 'stock' | 'reorderPoint'>): 'out' | 'low' | 'healthy' {
  if (row.stock <= 0) return 'out';
  return row.reorderPoint > 0 && row.stock <= row.reorderPoint ? 'low' : 'healthy';
}

function aggregateAmounts(rows: InventoryRow[], defaultCurrency: string) {
  const amounts = new Map<string, number>();
  for (const row of rows) {
    if (row.estimatedValue === null) continue;
    const currency = row.currency || defaultCurrency;
    amounts.set(currency, (amounts.get(currency) ?? 0) + row.estimatedValue);
  }
  return [...amounts.entries()].map(([currency, value]) => formatAmount(value, currency)).join(' · ') || '—';
}

export function InventoryScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [access, setAccess] = useState<AccessState>('checking');
  const [hasWorkspace, setHasWorkspace] = useState(true);
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState(ALL_BRANCHES);
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [products, setProducts] = useState<Product[]>([]);
  const [inventory, setInventory] = useState<InventoryRecord[]>([]);
  const [query, setQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user?.id) {
      setHasWorkspace(false);
      setAccess('denied');
      setProducts([]);
      setInventory([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setCurrencySymbol(workspace.currency);
      setHasWorkspace(Boolean(workspace.organizationId));
      if (!workspace.organizationId) {
        setAccess('denied');
        setProducts([]);
        setInventory([]);
        return;
      }

      const areas = ['products', 'stock_take', 'pos', 'profitability', 'dead_stock'] as const;
      const permissions = await Promise.all(areas.map((area) =>
        hasNativePermission(user.id, workspace.organizationId!, area, 'view'),
      ));
      if (!permissions.some(Boolean)) {
        setAccess('denied');
        setProducts([]);
        setInventory([]);
        return;
      }
      setAccess('allowed');

      const { data: branchData, error: branchError } = await supabase.rpc('get_inventory_branches', {
        _organization_id: workspace.organizationId,
      });
      if (branchError) throw branchError;
      const branchNames = ((branchData ?? []) as Branch[]).map((item) => item.branch_name);
      setBranches(branchNames);
      setBranch((current) => current !== ALL_BRANCHES && branchNames.includes(current) ? current : ALL_BRANCHES);

      const loadedProducts: Product[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('products')
          .select('id,sku,name,category,cost_price,currency')
          .eq('organization_id', workspace.organizationId)
          .order('name')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as Product[];
        loadedProducts.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const loadedInventory: InventoryRecord[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('inventory')
          .select('product_id,branch_name,current_stock,reorder_point')
          .eq('organization_id', workspace.organizationId)
          .order('product_id')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as InventoryRecord[];
        loadedInventory.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      setProducts(loadedProducts);
      setInventory(loadedInventory);
    } catch (error) {
      console.error('Could not load inventory:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load inventory. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => {
    const inventoryByProduct = new Map<string, InventoryRecord[]>();
    for (const record of inventory) {
      const records = inventoryByProduct.get(record.product_id) ?? [];
      records.push(record);
      inventoryByProduct.set(record.product_id, records);
    }
    return products.map((product): InventoryRow => {
      const records = (inventoryByProduct.get(product.id) ?? [])
        .filter((record) => branch === ALL_BRANCHES || record.branch_name === branch);
      const stock = records.reduce((sum, record) => sum + (Number(record.current_stock) || 0), 0);
      const reorderPoint = records.reduce((sum, record) => sum + (Number(record.reorder_point) || 0), 0);
      const unitCostValue = Number(product.cost_price);
      const unitCost = Number.isFinite(unitCostValue) && unitCostValue > 0 ? unitCostValue : null;
      return {
        ...product,
        stock,
        reorderPoint,
        branchCount: new Set(records.map((record) => record.branch_name)).size,
        unitCost,
        estimatedValue: unitCost === null ? null : Math.max(0, stock) * unitCost,
      };
    });
  }, [branch, inventory, products]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (term && !`${row.name} ${row.sku ?? ''} ${row.category ?? ''}`.toLowerCase().includes(term)) return false;
      const status = stockStatus(row);
      if (stockFilter === 'LOW') return status === 'low';
      if (stockFilter === 'OUT') return status === 'out';
      return true;
    });
  }, [query, rows, stockFilter]);

  const totalUnits = filtered.reduce((sum, row) => sum + row.stock, 0);
  const lowCount = filtered.filter((row) => stockStatus(row) === 'low').length;
  const outCount = filtered.filter((row) => stockStatus(row) === 'out').length;
  const missingCostCount = filtered.filter((row) => row.stock > 0 && row.unitCost === null).length;

  const exportRows = async () => {
    try {
      await shareCsv('stallo-inventory.csv', [
        ['Branch', 'Product', 'SKU', 'Category', 'Current stock', 'Reorder point', 'Unit cost', 'Estimated value', 'Stock status'],
        ...filtered.map((row) => [
          branch === ALL_BRANCHES ? 'All branches' : branch,
          row.name,
          row.sku,
          row.category,
          row.stock,
          row.reorderPoint,
          row.unitCost,
          row.estimatedValue,
          stockStatus(row),
        ]),
      ], 'Export inventory');
    } catch (error) {
      console.error('Could not export inventory:', error);
      Alert.alert('Could not export', friendlyErrorMessage(error, 'Inventory could not be exported.'));
    }
  };

  const renderRow = ({ item }: { item: InventoryRow }) => {
    const status = stockStatus(item);
    return (
      <View style={styles.row}>
        <View style={styles.rowHeading}>
          <View style={styles.rowCopy}>
            <Text style={styles.name}>{item.name}</Text>
            <Text style={styles.meta}>{item.sku || 'No SKU'} · {item.category || 'Uncategorized'}</Text>
          </View>
          <View style={[styles.badge, status === 'low' ? styles.lowBadge : status === 'out' ? styles.outBadge : styles.healthyBadge]}>
            <Text style={[styles.badgeText, status === 'low' ? styles.lowText : status === 'out' ? styles.outText : styles.healthyText]}>
              {status === 'out' ? 'Out of stock' : status === 'low' ? 'Low stock' : 'Healthy'}
            </Text>
          </View>
        </View>
        <View style={styles.rowDetails}>
          <Text style={styles.stockValue}>{item.stock.toLocaleString()} units</Text>
          <Text style={styles.reorderText}>{item.reorderPoint ? `Reorder at ${item.reorderPoint}` : 'No reorder point set'}</Text>
        </View>
        {item.unitCost === null
          ? <Text style={styles.costText}>Unit cost unavailable</Text>
          : <Text style={styles.costText}>
              {formatAmount(item.unitCost, item.currency || currencySymbol)} per unit · estimated stock cost {formatAmount(item.estimatedValue ?? 0, item.currency || currencySymbol)}
            </Text>}
        {branch === ALL_BRANCHES && item.branchCount > 1
          ? <Text style={styles.branchMeta}>Across {item.branchCount} branches</Text>
          : null}
      </View>
    );
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Inventory</Text>
          <Text style={styles.subtitle}>Current stock across your branches</Text>
        </View>
        {rows.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Export inventory" onPress={() => void exportRows()} style={[styles.exportButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
            <Ionicons name="document-outline" size={19} color={iconTileColors.foreground(colors.primaryForeground)} />
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh inventory" disabled={loading} onPress={() => { setRefreshing(true); void load(); }} style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primary) }]}>
          <Ionicons name="refresh" size={19} color={iconTileColors.foreground(colors.onPrimary)} />
        </Pressable>
      </View>

      {errorMessage ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorMessage}</Text>
          <Pressable onPress={() => { setRefreshing(true); void load(); }}><Text style={styles.retry}>Try again</Text></Pressable>
        </View>
      ) : null}

      {access === 'denied' ? (
        <View style={styles.centerMessage}>
          <Text style={styles.emptyTitle}>{errorMessage ? 'Could not verify access' : hasWorkspace ? 'Access not available' : 'No workspace found'}</Text>
          <Text style={styles.emptyText}>{errorMessage ?? (hasWorkspace ? 'You don’t have permission to view inventory for this workspace.' : 'Join or create a workspace to view its inventory.')}</Text>
        </View>
      ) : (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {[{ name: ALL_BRANCHES, label: 'All branches' }, ...branches.map((name) => ({ name, label: name }))].map((item) => (
              <Pressable
                key={item.name}
                accessibilityRole="button"
                accessibilityState={{ selected: branch === item.name }}
                onPress={() => setBranch(item.name)}
                style={[styles.chip, branch === item.name && styles.chipActive]}
              >
                <Text style={[styles.chipText, branch === item.name && styles.chipTextActive]}>{item.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <View style={styles.searchWrap}>
            <Ionicons name="search" size={17} color={colors.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Search product, SKU, or category" style={styles.search} />
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {([
              ['ALL', 'All stock'],
              ['LOW', 'Low stock'],
              ['OUT', 'Out of stock'],
            ] as const).map(([value, label]) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: stockFilter === value }}
                onPress={() => setStockFilter(value)}
                style={[styles.chip, stockFilter === value && styles.chipActive]}
              >
                <Text style={[styles.chipText, stockFilter === value && styles.chipTextActive]}>{label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <FlatList
            data={filtered}
            keyExtractor={(row) => row.id}
            renderItem={renderRow}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
            ListHeaderComponent={
              <View style={styles.summary}>
                <View style={styles.metrics}>
                  <Metric label="Products" value={rows.length.toLocaleString()} />
                  <Metric label="Units on hand" value={totalUnits.toLocaleString()} />
                  <Metric label="Low stock" value={lowCount.toLocaleString()} />
                  <Metric label="Out of stock" value={outCount.toLocaleString()} />
                </View>
                <Text style={styles.valuation}>
                  Estimated cost value: {aggregateAmounts(filtered, currencySymbol)}
                  {missingCostCount ? ` · ${missingCostCount} in-stock products missing cost` : ''}
                </Text>
                <Text style={styles.note}>Estimate uses current unit cost and on-hand stock; it is not an audited or historical valuation.</Text>
                <Text style={styles.resultCount}>{filtered.length.toLocaleString()} products shown</Text>
              </View>
            }
            ListEmptyComponent={
              loading ? <LoadingState label="Loading inventory" variant="list" itemType="product" count={5} /> :
                <View style={styles.empty}>
                  <Text style={styles.emptyTitle}>{rows.length ? 'No products match these filters' : 'No products yet'}</Text>
                  <Text style={styles.emptyText}>{rows.length ? 'Try another search or stock filter.' : 'Products and their stock levels will appear here.'}</Text>
                </View>
            }
          />
        </>
      )}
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
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  refresh: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  exportButton: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  errorBanner: { marginHorizontal: 14, marginTop: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  errorText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  retry: { marginTop: 8, color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  chips: { paddingHorizontal: 14, paddingVertical: 9, gap: 7 },
  chip: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  chipActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primary },
  chipText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  chipTextActive: { color: colors.onPrimary },
  searchWrap: { height: 46, marginHorizontal: 14, marginTop: 2, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 20, flexGrow: 1 },
  summary: { paddingTop: 7, paddingBottom: 8 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { width: '48%', flexGrow: 1, minHeight: 64, padding: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricLabel: { color: colors.muted, fontSize: 10 },
  metricValue: { marginTop: 6, color: colors.text, fontSize: 16, fontWeight: '700' },
  valuation: { marginTop: 10, color: colors.text, fontSize: 11, fontWeight: '600' },
  note: { marginTop: 4, color: colors.muted, fontSize: 10, lineHeight: 15 },
  resultCount: { marginTop: 9, color: colors.muted, fontSize: 10 },
  row: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowCopy: { flex: 1 },
  name: { color: colors.text, fontSize: 14, fontWeight: '600' },
  meta: { marginTop: 4, color: colors.muted, fontSize: 10 },
  badge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 10 },
  badgeText: { fontSize: 9, fontWeight: '700' },
  healthyBadge: { backgroundColor: colors.successSoft },
  healthyText: { color: colors.success },
  lowBadge: { backgroundColor: colors.warningSoft },
  lowText: { color: colors.warning },
  outBadge: { backgroundColor: colors.dangerSoft },
  outText: { color: colors.danger },
  rowDetails: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  stockValue: { color: colors.text, fontSize: 12, fontWeight: '700' },
  reorderText: { color: colors.muted, fontSize: 10 },
  costText: { marginTop: 5, color: colors.muted, fontSize: 10 },
  branchMeta: { marginTop: 4, color: colors.muted, fontSize: 10 },
  centerMessage: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 30 },
  empty: { alignItems: 'center', paddingHorizontal: 26, paddingVertical: 38 },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  emptyText: { marginTop: 6, color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center' },
});
