import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View, useColorScheme } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from '../AppIcon';
import { hasNativePermission } from '../access';
import { useAuth } from '../auth';
import { friendlyErrorMessage } from '../errorHandling';
import { LoadingState } from '../LoadingState';
import { supabase } from '../supabase';
import { colors, useIconTileColors } from '../theme';
import { AppText as Text, AppTextInput as TextInput } from '../Typography';
import { getNativeWorkspace } from '../workspace';

type CustomerOrder = {
  id: string;
  reference_id: string | null;
  status: string;
  payment_method: string | null;
  subtotal: number;
  tax: number;
  discount: number;
  total_amount: number;
  branch_name: string | null;
  sales_channel: string | null;
  source_channel: string | null;
  created_at: string;
  paid_at: string | null;
};
type OrderLine = { id: string; quantity: number; unit_price: number; subtotal: number; product_name: string | null };
type PeriodFilter = 'today' | '7d' | '30d' | '90d' | 'all';

const pageSize = 500;
const statusFilters = ['ALL', 'PENDING', 'PAID', 'DEBT', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
const periodFilters: { key: PeriodFilter; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'all', label: 'All time' },
];
const sourceLabels: Record<string, string> = {
  POS: 'Offline Store',
  ONLINE: 'Online Store (Website)',
  WHATSAPP: 'WhatsApp',
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  TIKTOK: 'TikTok',
  PHYSICAL_OFFICE: 'In person',
  ONLINE_BOOKING: 'Online booking',
};

const money = (value: number, currency: string) =>
  `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

const dateLabel = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const sourceLabel = (source: string) =>
  sourceLabels[source] ?? source.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
const recordLabel = (order: Pick<CustomerOrder, 'sales_channel' | 'source_channel'>) =>
  order.sales_channel === 'POS' || order.source_channel === 'POS' ? 'sale' : 'order';

function periodStart(period: PeriodFilter) {
  if (period === 'all') return null;
  const days = period === 'today' ? 1 : Number.parseInt(period, 10);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return start.getTime();
}

export default function CustomerOrdersScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const params = useLocalSearchParams<{ customerId?: string; customerName?: string }>();
  const customerId = typeof params.customerId === 'string' ? params.customerId : '';
  const routeCustomerName = typeof params.customerName === 'string' ? params.customerName : '';
  const [customerName, setCustomerName] = useState(routeCustomerName);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('all');
  const [canViewOrders, setCanViewOrders] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<CustomerOrder | null>(null);
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const loadRequest = useRef(0);
  const linesRequest = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    if (!user?.id) {
      setOrders([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!customerId) {
      setCanViewOrders(false);
      setOrders([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      if (requestId !== loadRequest.current) return;
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setCanViewOrders(false);
        setOrders([]);
        return;
      }

      const [
        customersAllowed,
        ordersAllowed,
        posAllowed,
        endOfDayAllowed,
        accountingAllowed,
        financialsAllowed,
        profitabilityAllowed,
        serviceInvoicesAllowed,
      ] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'orders', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'pos', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'accounting', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'financials', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'profitability', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'service_invoices', 'view'),
      ]);
      if (requestId !== loadRequest.current) return;
      const allowed = customersAllowed && (
        ordersAllowed || posAllowed || endOfDayAllowed || accountingAllowed ||
        financialsAllowed || profitabilityAllowed || serviceInvoicesAllowed
      );
      setCanViewOrders(allowed);
      if (!allowed) {
        setOrders([]);
        return;
      }

      const { data: customer, error: customerError } = await supabase
        .from('customers')
        .select('name')
        .eq('organization_id', workspace.organizationId)
        .eq('id', customerId)
        .maybeSingle();
      if (customerError) throw customerError;
      if (!customer) throw new Error('This customer is no longer available in the workspace.');
      if (requestId !== loadRequest.current) return;
      setCustomerName(customer.name);

      const allOrders: CustomerOrder[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from('orders')
          .select('id,reference_id,status,payment_method,subtotal,tax,discount,total_amount,branch_name,sales_channel,source_channel,created_at,paid_at')
          .eq('organization_id', workspace.organizationId)
          .eq('customer_id', customerId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        const page = (data ?? []) as CustomerOrder[];
        allOrders.push(...page);
        if (page.length < pageSize) break;
        if (allOrders.length >= 100_000) {
          throw new Error('This customer has more than 100,000 orders. Narrow the history before trying again.');
        }
        if (requestId !== loadRequest.current) return;
      }
      if (requestId !== loadRequest.current) return;
      setOrders(allOrders);
    } catch (error) {
      if (requestId !== loadRequest.current) return;
      console.error('Could not load customer orders:', error);
      Alert.alert('Customer orders unavailable', friendlyErrorMessage(error, 'We couldn’t load this customer’s orders. Please try again.'));
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [customerId, user?.id]);

  useEffect(() => {
    void load();
    return () => { loadRequest.current += 1; };
  }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const start = periodStart(periodFilter);
    return orders.filter((order) => {
      if (statusFilter !== 'ALL' && order.status !== statusFilter) return false;
      if (start !== null && new Date(order.created_at).getTime() < start) return false;
      return !term || `${order.reference_id ?? ''} ${customerName} ${order.status} ${order.payment_method ?? ''}`.toLowerCase().includes(term);
    });
  }, [orders, query, customerName, statusFilter, periodFilter]);

  const salesTotal = filtered.reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
  const collectedTotal = filtered.filter((order) => order.status === 'PAID').reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
  const onAccountTotal = filtered.filter((order) => order.status === 'DEBT').reduce((sum, order) => sum + Number(order.total_amount || 0), 0);

  const openDetails = async (order: CustomerOrder) => {
    const requestId = ++linesRequest.current;
    setSelected(order);
    setLines([]);
    setLinesLoading(true);
    if (!organizationId) {
      setLinesLoading(false);
      return;
    }
    try {
      const { data, error } = await supabase.from('order_items')
        .select('id,quantity,unit_price,subtotal,product_name')
        .eq('organization_id', organizationId)
        .eq('order_id', order.id);
      if (error) throw error;
      if (requestId === linesRequest.current) setLines((data ?? []) as OrderLine[]);
    } catch (error) {
      if (requestId !== linesRequest.current) return;
      console.error('Could not load customer sale details:', error);
      const label = recordLabel(order);
      Alert.alert(`${label.replace(/^./, (letter) => letter.toUpperCase())} items unavailable`, friendlyErrorMessage(error, `We couldn’t load the items for this ${label}.`));
    } finally {
      if (requestId === linesRequest.current) setLinesLoading(false);
    }
  };

  const closeDetails = () => {
    linesRequest.current += 1;
    setSelected(null);
    setLines([]);
    setLinesLoading(false);
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton
          accessibilityLabel="Back to customers"
          onPress={() => router.canGoBack() ? router.back() : router.replace('/workspace/customers')}
          style={styles.backButton}
          iconSize={23}
        />
        <View style={styles.headerText}>
          <Text style={styles.title}>Sales</Text>
          <Text style={styles.subtitle} numberOfLines={1}>{customerName || routeCustomerName || 'Customer order history'}</Text>
        </View>
      </View>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search reference, status or payment" style={styles.search} returnKeyType="search" />
      </View>
      <ScrollView horizontal style={[styles.filterScroll, styles.periodFilterScroll]} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {periodFilters.map((period) => (
          <Pressable key={period.key} accessibilityRole="button" accessibilityState={{ selected: periodFilter === period.key }} onPress={() => setPeriodFilter(period.key)} style={[styles.filterChip, periodFilter === period.key && styles.filterChipActive]}>
            <Text style={[styles.filterText, periodFilter === period.key && styles.filterTextActive]}>{period.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView horizontal style={styles.filterScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {statusFilters.map((status) => (
          <Pressable key={status} accessibilityRole="button" accessibilityState={{ selected: statusFilter === status }} onPress={() => setStatusFilter(status)} style={[styles.filterChip, status === 'ALL' && styles.filterChipAll, statusFilter === status && styles.filterChipActive]}>
            <Text numberOfLines={1} style={[styles.filterText, statusFilter === status && styles.filterTextActive]}>{status === 'ALL' ? 'ALL STATUSES' : status}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.summaryRow}>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>Sales</Text><Text style={styles.summaryValue} numberOfLines={1}>{money(salesTotal, currency)}</Text></View>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>Collected</Text><Text style={styles.summaryValue} numberOfLines={1}>{money(collectedTotal, currency)}</Text></View>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>On account</Text><Text style={styles.summaryValue} numberOfLines={1}>{money(onAccountTotal, currency)}</Text></View>
      </View>
      {loading ? (
        <LoadingState label="Loading customer orders" variant="list" itemType="order" count={5} />
      ) : (
        <FlatList
          data={canViewOrders ? filtered : []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={filtered.length ? styles.list : styles.emptyList}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <View style={[styles.emptyIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={23} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
              <Text style={styles.emptyTitle}>{canViewOrders ? query || statusFilter !== 'ALL' || periodFilter !== 'all' ? 'No matching sales' : 'No sales yet' : 'Sales history unavailable'}</Text>
              <Text style={styles.emptyText}>
                {canViewOrders ? 'Sales linked to this customer will appear here.' : 'You need customer and sales history access to view these records.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => void openDetails(item)}
              accessibilityRole="button"
              accessibilityHint={`Show ${recordLabel(item)} details`}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            >
              <View style={[styles.orderIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
              <View style={styles.orderInfo}>
                <Text style={styles.orderTitle} numberOfLines={1}>{item.reference_id || `${recordLabel(item) === 'sale' ? 'Sale' : 'Order'} ${item.id.slice(0, 8)}`}</Text>
                <Text style={styles.orderMeta} numberOfLines={1}>{customerName} · {dateLabel(item.created_at)}</Text>
                <View style={styles.badges}>
                  <Text style={[styles.status, item.status === 'PAID' && (isDark ? styles.statusPaid : styles.statusPaidLight)]}>{item.status}</Text>
                  <Text style={styles.payment}>{item.payment_method || 'Payment pending'}</Text>
                </View>
              </View>
              <View style={styles.rowActions}><Text style={styles.amount}>{money(item.total_amount, currency)}</Text></View>
            </Pressable>
          )}
        />
      )}
      {selected && (
        <Modal visible transparent animationType="slide" onRequestClose={closeDetails}>
          <View style={styles.backdrop}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss ${recordLabel(selected)} details`} onPress={closeDetails} style={StyleSheet.absoluteFill} />
            <View style={styles.sheet}>
              <View style={styles.sheetHandle} />
              <View style={styles.sheetHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sheetTitle}>{recordLabel(selected).replace(/^./, (letter) => letter.toUpperCase())} details</Text>
                  <Text style={styles.sheetSubtitle}>{selected.reference_id || selected.id.slice(0, 8)}</Text>
                </View>
                <Pressable onPress={closeDetails} accessibilityLabel="Close sale details" style={[styles.close, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="close" size={20} color={iconTileColors.foreground(colors.muted)} /></Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.detailsContent} showsVerticalScrollIndicator={false}>
                <View style={styles.totalCard}>
                  <Text style={styles.totalLabel}>{recordLabel(selected).replace(/^./, (letter) => letter.toUpperCase())} total</Text>
                  <Text style={styles.totalValue}>{money(selected.total_amount, currency)}</Text>
                  <Text style={styles.totalMeta}>{selected.status} · {selected.payment_method || 'Payment not recorded'}</Text>
                </View>
                <View style={styles.detailGrid}>
                  <Detail label="Customer" value={customerName} />
                  <Detail label="Branch" value={selected.branch_name || 'Main'} />
                  <Detail label="Created" value={dateLabel(selected.created_at)} />
                  <Detail label="Paid" value={selected.paid_at ? dateLabel(selected.paid_at) : 'Not paid'} />
                  <Detail label="Subtotal" value={money(selected.subtotal, currency)} />
                  <Detail label="Tax / discount" value={`${money(selected.tax, currency)} / ${money(selected.discount, currency)}`} />
                  <Detail label="Sale source" value={sourceLabel(selected.source_channel || selected.sales_channel || 'POS')} />
                </View>
                <Text style={styles.itemsTitle}>Items</Text>
                {linesLoading ? <LoadingState label={`Loading ${recordLabel(selected)} items`} variant="list" itemType="line" count={3} /> : lines.length ? lines.map((line) => (
                  <View key={line.id} style={styles.line}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.lineName}>{line.product_name || 'Product'}</Text>
                      <Text style={styles.lineMeta}>{line.quantity} × {money(line.unit_price, currency)}</Text>
                    </View>
                    <Text style={styles.lineAmount}>{money(line.subtotal, currency)}</Text>
                  </View>
                )) : <Text style={styles.emptyItems}>No item details available.</Text>}
              </ScrollView>
            </View>
          </View>
        </Modal>
      )}
    </SafeAreaView>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <View style={styles.detail}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue} numberOfLines={2}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 65, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  headerText: { flex: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 21, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 3 },
  searchWrap: { height: 48, margin: 14, marginBottom: 4, paddingHorizontal: 13, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 9 },
  search: { flex: 1, fontSize: 14, color: colors.text },
  filterScroll: { height: 40, flexGrow: 0, flexShrink: 0 },
  periodFilterScroll: { marginBottom: 4 },
  filterRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 6 },
  filterChip: { height: 30, flexGrow: 0, flexShrink: 0, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  filterChipAll: { width: 100, minWidth: 100, maxWidth: 100, flex: 0 },
  filterChipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  filterText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  filterTextActive: { color: colors.primaryForeground },
  summaryRow: { flexDirection: 'row', gap: 7, paddingHorizontal: 14, paddingVertical: 7 },
  summaryCard: { flex: 1, minWidth: 0, padding: 10, borderRadius: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  summaryLabel: { color: colors.muted, fontSize: 9, fontWeight: '500' },
  summaryValue: { color: colors.text, fontSize: 12, fontWeight: '700', marginTop: 4 },
  list: { padding: 14, gap: 9, paddingBottom: 28 },
  emptyList: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  empty: { alignItems: 'center', paddingHorizontal: 20 },
  emptyIcon: { width: 54, height: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: colors.primarySoft },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 14 },
  emptyText: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 6 },
  card: { minHeight: 88, borderRadius: 17, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardPressed: { opacity: 0.8 },
  orderIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  orderInfo: { flex: 1, minWidth: 0 },
  orderTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  orderMeta: { color: colors.muted, fontSize: 10, marginTop: 4 },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  status: { color: colors.warning, backgroundColor: colors.warningSoft, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, overflow: 'hidden', fontSize: 9, fontWeight: '700' },
  statusPaid: { color: colors.success, backgroundColor: colors.successSoft },
  statusPaidLight: { color: colors.primary, backgroundColor: colors.brandSurfaceSecondary },
  payment: { color: colors.muted, fontSize: 9 },
  rowActions: { alignItems: 'flex-end' },
  amount: { color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  sheet: { maxHeight: '90%', paddingHorizontal: 18, paddingTop: 10, paddingBottom: 16, backgroundColor: colors.surfaceElevated, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginBottom: 14 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  sheetTitle: { color: colors.text, fontSize: 20, fontWeight: '700' },
  sheetSubtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  close: { width: 34, height: 34, borderRadius: 11, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  detailsContent: { paddingBottom: 12 },
  totalCard: { borderRadius: 17, backgroundColor: colors.brandSurface, padding: 16, marginBottom: 12 },
  totalLabel: { color: colors.secondaryText, fontSize: 11, fontWeight: '500' },
  totalValue: { color: colors.brandText, fontSize: 25, fontWeight: '700', marginTop: 5 },
  totalMeta: { color: colors.secondaryText, fontSize: 10, marginTop: 6 },
  detailGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  detail: { width: '48%', minHeight: 58, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 9 },
  detailLabel: { color: colors.muted, fontSize: 9, fontWeight: '500' },
  detailValue: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 5 },
  itemsTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 16, marginBottom: 5 },
  line: { minHeight: 56, flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  lineName: { color: colors.text, fontSize: 12, fontWeight: '600' },
  lineMeta: { color: colors.muted, fontSize: 10, marginTop: 3 },
  lineAmount: { color: colors.text, fontSize: 12, fontWeight: '700' },
  emptyItems: { color: colors.muted, fontSize: 11, textAlign: 'center', paddingVertical: 18 },
});
