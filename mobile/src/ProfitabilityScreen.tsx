import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { LoadingState } from './LoadingState';
import { useAuth } from './auth';
import { hasNativePermission } from './access';
import { colors } from './theme';
import { supabase } from './supabase';
import { getNativeWorkspace } from './workspace';
import { friendlyErrorMessage } from './errorHandling';
import { shareCsv } from './shareCsv';

type ProductVelocity = {
  product_id: string;
  name: string;
  sku: string | null;
  category: string | null;
  base_price: number | null;
  cost_price: number | null;
  margin_pct: number | null;
  units_sold_30d: number | null;
  revenue_30d: number | null;
  profit_30d: number | null;
  last_movement_at: string | null;
  days_since_movement: number | null;
  total_stock: number | null;
};

type SortMode = 'margin' | 'velocity';
type AccessState = 'checking' | 'allowed' | 'denied';
const PRODUCT_PAGE_SIZE = 1000;
const VIEW_BATCH_SIZE = 200;

function amount(value: number | null | undefined, currency: string) {
  return `${currency}${Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export default function ProfitabilityScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [access, setAccess] = useState<AccessState>('checking');
  const [hasWorkspace, setHasWorkspace] = useState(true);
  const [rows, setRows] = useState<ProductVelocity[]>([]);
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('margin');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const checkAccess = async () => {
      if (!user?.id) {
        setHasWorkspace(false);
        setAccess('denied');
        return;
      }

      try {
        const workspace = await getNativeWorkspace(user.id);
        if (!active) return;
        setOrganizationId(workspace.organizationId);
        setCurrency(workspace.currency);
        setHasWorkspace(Boolean(workspace.organizationId));
        if (!workspace.organizationId) {
          setAccess('denied');
          return;
        }
        const allowed = await hasNativePermission(user.id, workspace.organizationId, 'profitability', 'view');
        if (active) setAccess(allowed ? 'allowed' : 'denied');
      } catch (error) {
        console.error('Could not check profitability access:', error);
        if (active) {
          setErrorMessage(friendlyErrorMessage(error, 'We couldn’t verify access to profitability.'));
          setAccess('denied');
        }
      }
    };
    void checkAccess();
    return () => { active = false; };
  }, [user?.id]);

  const load = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const productIds: string[] = [];
      for (let from = 0; ; from += PRODUCT_PAGE_SIZE) {
        const { data, error } = await supabase.from('products')
          .select('id')
          .eq('organization_id', organizationId)
          .order('id')
          .range(from, from + PRODUCT_PAGE_SIZE - 1);
        if (error) throw error;
        const page = data ?? [];
        productIds.push(...page.map((product) => product.id));
        if (page.length < PRODUCT_PAGE_SIZE) break;
      }

      const loaded: ProductVelocity[] = [];
      for (let start = 0; start < productIds.length; start += VIEW_BATCH_SIZE) {
        const batch = productIds.slice(start, start + VIEW_BATCH_SIZE);
        const { data, error } = await supabase.from('product_velocity')
          .select('product_id,name,sku,category,base_price,cost_price,margin_pct,units_sold_30d,revenue_30d,profit_30d,last_movement_at,days_since_movement,total_stock')
          .in('product_id', batch)
          .order('margin_pct', { ascending: false })
          .range(0, batch.length - 1);
        if (error) throw error;
        loaded.push(...(data ?? []) as ProductVelocity[]);
      }
      setRows(loaded);
    } catch (error) {
      console.error('Could not load profitability:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load profitability. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [organizationId]);

  useEffect(() => {
    if (access === 'allowed') void load();
  }, [access, load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows
      .filter((row) => !term || `${row.name} ${row.sku ?? ''} ${row.category ?? ''}`.toLowerCase().includes(term))
      .sort((a, b) => sortMode === 'margin'
        ? Number(b.margin_pct ?? 0) - Number(a.margin_pct ?? 0)
        : Number(b.units_sold_30d ?? 0) - Number(a.units_sold_30d ?? 0));
  }, [query, rows, sortMode]);

  const revenue = rows.reduce((sum, row) => sum + Number(row.revenue_30d ?? 0), 0);
  const grossProfit = rows.reduce((sum, row) => sum + Number(row.profit_30d ?? 0), 0);
  const unitsSold = rows.reduce((sum, row) => sum + Number(row.units_sold_30d ?? 0), 0);
  const averageMargin = rows.length
    ? rows.reduce((sum, row) => sum + Number(row.margin_pct ?? 0), 0) / rows.length
    : 0;

  const exportRows = async () => {
    try {
      await shareCsv('stallo-profitability.csv', [
        ['Product', 'SKU', 'Category', 'Price', 'Cost', 'Margin %', 'Units sold (30d)', 'Revenue (30d)', 'Gross profit (30d)', 'Stock'],
        ...filtered.map((row) => [
          row.name, row.sku, row.category, row.base_price, row.cost_price, row.margin_pct,
          row.units_sold_30d, row.revenue_30d, row.profit_30d, row.total_stock,
        ]),
      ], 'Export profitability');
    } catch (error) {
      console.error('Could not export profitability:', error);
      Alert.alert('Could not export', friendlyErrorMessage(error, 'Profitability could not be exported.'));
    }
  };

  const renderRow = ({ item }: { item: ProductVelocity }) => (
    <View style={styles.productCard}>
      <View style={styles.productHeading}>
        <View style={styles.productCopy}>
          <Text style={styles.productName}>{item.name}</Text>
          <Text style={styles.productMeta}>{item.sku || 'SKU unavailable'}{item.category ? ` · ${item.category}` : ''}</Text>
        </View>
        <View style={styles.marginPill}>
          <Text style={styles.marginValue}>{Number(item.margin_pct ?? 0).toFixed(1)}%</Text>
          <Text style={styles.marginCaption}>margin</Text>
        </View>
      </View>
      <View style={styles.priceRow}>
        <Text style={styles.detailText}>Price {amount(item.base_price, currency)}</Text>
        <Text style={styles.detailText}>Cost {amount(item.cost_price, currency)}</Text>
        <Text style={styles.detailText}>Stock {Number(item.total_stock ?? 0).toLocaleString()}</Text>
      </View>
      <View style={styles.salesGrid}>
        <SalesValue label="Units / 30d" value={Number(item.units_sold_30d ?? 0).toLocaleString()} />
        <SalesValue label="Revenue / 30d" value={amount(item.revenue_30d, currency)} />
        <SalesValue label="Gross profit / 30d" value={amount(item.profit_30d, currency)} />
      </View>
      {item.last_movement_at ? (
        <Text style={styles.lastMovement}>Last stock movement {new Date(item.last_movement_at).toLocaleDateString()}</Text>
      ) : <Text style={styles.lastMovement}>No recorded stock movement</Text>}
    </View>
  );

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Profitability</Text>
          <Text style={styles.subtitle}>Product margins and the last 30 days</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Export profitability" disabled={!filtered.length} onPress={() => void exportRows()} style={[styles.exportButton, !filtered.length && styles.disabled]}>
          <Ionicons name="document-outline" size={17} color={colors.onPrimary} />
          <Text style={styles.exportText}>Export</Text>
        </Pressable>
      </View>
      {errorMessage ? <Text style={styles.errorBanner}>{errorMessage}</Text> : null}
      {access === 'denied' ? (
        <View style={styles.centerMessage}>
          <Text style={styles.emptyTitle}>{hasWorkspace ? 'Access not available' : 'No workspace found'}</Text>
          <Text style={styles.emptyText}>{errorMessage ?? (hasWorkspace
            ? 'You don’t have permission to view profitability for this workspace.'
            : 'Join a workspace to see product profitability.')}</Text>
        </View>
      ) : (
        <>
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={17} color={colors.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Search product, SKU, or category" style={styles.search} />
          </View>
          <FlatList
            data={filtered}
            keyExtractor={(row) => row.product_id}
            renderItem={renderRow}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
            ListHeaderComponent={
              <View>
                <View style={styles.metrics}>
                  <Metric label="Revenue · 30 days" value={amount(revenue, currency)} />
                  <Metric label="Gross profit · 30 days" value={amount(grossProfit, currency)} />
                  <Metric label="Units sold · 30 days" value={unitsSold.toLocaleString()} />
                  <Metric label="Average margin" value={`${averageMargin.toFixed(1)}%`} />
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sortChoices}>
                  {([
                    ['margin', 'Highest margin'],
                    ['velocity', 'Fastest moving'],
                  ] as const).map(([value, label]) => (
                    <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: sortMode === value }} onPress={() => setSortMode(value)} style={[styles.sortChip, sortMode === value && styles.sortChipSelected]}>
                      <Text style={[styles.sortText, sortMode === value && styles.sortTextSelected]}>{label}</Text>
                    </Pressable>
                  ))}
                  <Text style={styles.resultCount}>{filtered.length} products</Text>
                </ScrollView>
              </View>
            }
            ListEmptyComponent={
              loading ? <LoadingState label="Loading profitability" variant="list" itemType="product" count={5} /> :
                <Text style={styles.emptyText}>{errorMessage ? 'Profitability could not be loaded.' : rows.length ? 'No products match this search.' : 'Add products to see their price, cost, sales, and margins here.'}</Text>
            }
          />
        </>
      )}
    </SafeAreaView>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <View style={styles.metric}><Text style={styles.metricLabel}>{label}</Text><Text numberOfLines={1} style={styles.metricValue}>{value}</Text></View>;
}

function SalesValue({ label, value }: { label: string; value: string }) {
  return <View style={styles.salesValue}><Text style={styles.salesLabel}>{label}</Text><Text numberOfLines={1} style={styles.salesText}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 10, marginTop: 3 },
  exportButton: { height: 38, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.primary },
  exportText: { color: colors.onPrimary, fontSize: 12, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  errorBanner: { marginHorizontal: 14, marginTop: 10, padding: 11, borderRadius: 12, color: colors.text, backgroundColor: colors.dangerSoft, fontSize: 12 },
  searchWrap: { height: 46, marginHorizontal: 14, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 22, flexGrow: 1 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 12, paddingBottom: 10 },
  metric: { minWidth: '47%', flexGrow: 1, minHeight: 72, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricLabel: { color: colors.muted, fontSize: 10 },
  metricValue: { marginTop: 7, color: colors.text, fontSize: 16, fontWeight: '700' },
  sortChoices: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5, paddingBottom: 12 },
  sortChip: { paddingHorizontal: 13, paddingVertical: 9, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  sortChipSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primary },
  sortText: { color: colors.text, fontSize: 11, fontWeight: '600' },
  sortTextSelected: { color: colors.onPrimary },
  resultCount: { color: colors.muted, fontSize: 11, marginLeft: 'auto' },
  productCard: { marginBottom: 10, padding: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  productHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  productCopy: { flex: 1 },
  productName: { color: colors.text, fontSize: 14, fontWeight: '700' },
  productMeta: { marginTop: 4, color: colors.muted, fontSize: 10 },
  marginPill: { minWidth: 64, alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6, borderRadius: 12, backgroundColor: colors.successSoft },
  marginValue: { color: colors.success, fontSize: 14, fontWeight: '700' },
  marginCaption: { marginTop: 1, color: colors.muted, fontSize: 9 },
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6, marginTop: 12 },
  detailText: { color: colors.secondaryText, fontSize: 10 },
  salesGrid: { flexDirection: 'row', gap: 6, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  salesValue: { flex: 1, minWidth: 0 },
  salesLabel: { color: colors.muted, fontSize: 9 },
  salesText: { marginTop: 4, color: colors.text, fontSize: 11, fontWeight: '600' },
  lastMovement: { marginTop: 9, color: colors.muted, fontSize: 10 },
  centerMessage: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 30 },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  emptyText: { paddingVertical: 22, color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
});
