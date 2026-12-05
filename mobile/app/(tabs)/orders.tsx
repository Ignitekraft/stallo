import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View, useColorScheme } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { AppIcon as Ionicons } from '../../src/AppIcon';
import { supabase } from '../../src/supabase';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace } from '../../src/workspace';
import { colors, useIconTileColors } from '../../src/theme';
import { LoadingState } from '../../src/LoadingState';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';

type Order = {
  id: string;
  reference_id: string | null;
  customer_id: string | null;
  customer: { name: string | null } | { name: string | null }[] | null;
  status: string;
  payment_method: string | null;
  subtotal: number;
  tax: number;
  discount: number;
  total_amount: number;
  branch_name: string;
  sales_channel: string;
  source_channel: string;
  created_at: string;
  paid_at: string | null;
};
type OrderLine = {
  id: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  product_name: string | null;
};
const statuses = ['PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
const paymentMethods = ['CASH', 'CARD', 'TRANSFER', 'POS', 'CREDIT'];
const statusFilters = ['ALL', 'PENDING', 'PAID', 'DEBT', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
const periodFilters = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'all', label: 'All time' },
] as const;
type PeriodFilter = typeof periodFilters[number]['key'];
const amount = (value: number, currency: string) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const customerName = (customer: Order['customer']) => Array.isArray(customer) ? customer[0]?.name : customer?.name;
const recordLabel = (order: Pick<Order, 'sales_channel' | 'source_channel'>) =>
  order.sales_channel === 'POS' || order.source_channel === 'POS' ? 'sale' : 'order';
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
const sourceLabel = (source: string) =>
  sourceLabels[source] ?? source.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
const dateLabel = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function periodStart(period: PeriodFilter) {
  const days = periodFilters.find((item) => item.key === period)?.key === 'all'
    ? null
    : period === 'today' ? 1 : Number.parseInt(period, 10);
  if (!days) return null;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return start.getTime();
}

export default function OrdersScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [rows, setRows] = useState<Order[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<Order | null>(null);
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editStatus, setEditStatus] = useState('PENDING');
  const [editPayment, setEditPayment] = useState('CASH');
  const [saving, setSaving] = useState(false);
  const loadRequest = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    if (!user?.id) {
      setRows([]);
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
        setRows([]);
        return;
      }
      let request = supabase
        .from('orders')
        .select('id,reference_id,customer_id,status,payment_method,subtotal,tax,discount,total_amount,branch_name,sales_channel,source_channel,created_at,paid_at,customer:customers!orders_customer_id_fkey(name)')
        .eq('organization_id', workspace.organizationId);
      if (statusFilter !== 'ALL') request = request.eq('status', statusFilter);
      const start = periodStart(periodFilter);
      if (start !== null) request = request.gte('created_at', new Date(start).toISOString());
      const { data, error } = await request.order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      if (requestId !== loadRequest.current) return;
      setRows((data ?? []) as Order[]);
    } catch (error) {
      if (requestId !== loadRequest.current) return;
      console.error('Could not load orders:', error);
      Alert.alert('Could not load sales and orders', friendlyErrorMessage(error, 'We couldn’t load sales and orders. Pull down to try again.'));
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [user?.id, statusFilter, periodFilter]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { loadRequest.current += 1; };
  }, [load]));

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter((order) => {
      return !term || `${order.reference_id ?? ''} ${customerName(order.customer) ?? ''} ${order.status} ${order.payment_method ?? ''}`.toLowerCase().includes(term);
    });
  }, [rows, query]);
  const salesTotal = filtered.reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
  const paidTotal = filtered.filter((order) => order.status === 'PAID').reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
  const receivablesTotal = filtered.filter((order) => order.status === 'DEBT').reduce((sum, order) => sum + Number(order.total_amount || 0), 0);

  const openDetails = async (order: Order) => {
    setSelected(order);
    setEditing(false);
    setLines([]);
    setLinesLoading(true);
    if (!organizationId) {
      setLinesLoading(false);
      return;
    }
    const { data, error } = await supabase.from('order_items').select('id,quantity,unit_price,subtotal,product_name').eq('organization_id', organizationId).eq('order_id', order.id);
    if (error) {
      console.error('Could not load order details:', error);
      const label = recordLabel(order);
      Alert.alert(`${label.replace(/^./, (letter) => letter.toUpperCase())} items unavailable`, friendlyErrorMessage(error, `We couldn’t load the items for this ${label}.`));
    } else {
      setLines((data ?? []) as OrderLine[]);
    }
    setLinesLoading(false);
  };

  const beginEdit = (order: Order) => {
    if (order.status === 'PAID') {
      const label = recordLabel(order);
      Alert.alert(`Paid ${label} is locked`, `Paid ${label}s cannot be edited here because financial records are already posted.`);
      return;
    }
    if (order.status === 'DEBT') {
      Alert.alert(
        'Settle this credit sale in Receivables',
        'Record the payment there so the customer balance and payment history stay accurate.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Receivables', onPress: () => router.push('/workspace/debtors') },
        ],
      );
      return;
    }
    setSelected(order);
    setEditStatus(order.status || 'PENDING');
    setEditPayment(order.payment_method || 'CASH');
    setEditing(true);
  };

  const saveOrder = async () => {
    if (!organizationId || !selected || saving) return;
    if (selected.status === 'DEBT' && editStatus === 'PAID') {
      Alert.alert(
        'Settle this credit sale in Receivables',
        'Record the payment there so the customer balance and payment history stay accurate.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Receivables', onPress: () => { closeDetails(); router.push('/workspace/debtors'); } },
        ],
      );
      return;
    }
    setSaving(true);
    try {
      let updated: Order;
      if (editStatus === 'PAID') {
        const label = recordLabel(selected);
        if (selected.status !== 'PENDING') {
          throw new Error(`Only pending ${label}s can be marked paid from Edit.`);
        }
        if (editPayment !== selected.payment_method) {
          throw new Error(`Save the payment method first, then reopen the ${label} to mark it paid.`);
        }
        if (!['CASH', 'CARD', 'TRANSFER', 'POS'].includes(editPayment)) {
          throw new Error('Credit sales must be settled from Receivables.');
        }
        if (editPayment === 'CARD' && selected.sales_channel !== 'POS') {
          throw new Error('Card payments can only be confirmed here for an external POS terminal sale.');
        }
        const methodLabel = paymentMethods.includes(editPayment) ? editPayment.toLowerCase() : 'payment';
        const confirmed = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            resolve(value);
          };
          Alert.alert(
            editPayment === 'CARD'
              ? 'Confirm card terminal payment'
              : 'Confirm payment received',
            `Only continue if the full ${methodLabel} payment has been received.`,
            [
              { text: 'Not received', style: 'cancel', onPress: () => finish(false) },
              { text: 'Confirm and mark paid', onPress: () => finish(true) },
            ],
            { cancelable: true, onDismiss: () => finish(false) },
          );
        });
        if (!confirmed) return;

        let checkoutError: unknown = null;
        if (editPayment === 'CASH') {
          const result = await supabase.rpc('checkout_order', { _order_id: selected.id, _payment_method: 'CASH' });
          checkoutError = result.error;
        } else if (editPayment === 'TRANSFER') {
          const result = await supabase.rpc('confirm_manual_bank_transfer', { _order_id: selected.id });
          checkoutError = result.error;
        } else if (editPayment === 'POS' || editPayment === 'CARD') {
          const result = await supabase.rpc('confirm_manual_pos_payment', { _order_id: selected.id });
          checkoutError = result.error;
        } else {
          throw new Error('This payment method cannot be manually confirmed.');
        }

        const { data, error: readError } = await supabase
          .from('orders')
          .select('id,reference_id,customer_id,status,payment_method,subtotal,tax,discount,total_amount,branch_name,sales_channel,source_channel,created_at,paid_at,customer:customers!orders_customer_id_fkey(name)')
          .eq('organization_id', organizationId)
          .eq('id', selected.id)
          .single();
        if (readError) throw checkoutError ?? readError;
        if (data.status !== 'PAID') {
          throw checkoutError ?? new Error(`Payment has not been confirmed. The ${label} is still pending.`);
        }
        if (checkoutError) {
          console.warn('Checkout response was interrupted, but the order is confirmed paid.', checkoutError);
        }
        updated = data as Order;
      } else {
        const { data, error } = await supabase
          .from('orders')
          .update({ status: editStatus as Order['status'], payment_method: editPayment })
          .eq('organization_id', organizationId)
          .eq('id', selected.id)
          .select('id,reference_id,customer_id,status,payment_method,subtotal,tax,discount,total_amount,branch_name,sales_channel,source_channel,created_at,paid_at,customer:customers!orders_customer_id_fkey(name)')
          .single();
        if (error) throw error;
        updated = data as Order;
      }
      setRows((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelected(updated);
      setEditing(false);
      void load();
    } catch (error) {
      console.error('Could not update order:', error);
      const label = recordLabel(selected);
      Alert.alert(`Could not save ${label}`, friendlyErrorMessage(error, `We couldn’t update this ${label}. Check Sales & Orders before trying again.`));
    } finally {
      setSaving(false);
    }
  };

  const closeDetails = () => {
    setSelected(null);
    setEditing(false);
    setLines([]);
  };

  const openReceivables = () => {
    closeDetails();
    router.push('/workspace/debtors');
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <View><Text style={styles.title}>Sales &amp; Orders</Text><Text style={styles.subtitle}>{filtered.length} record{filtered.length === 1 ? '' : 's'} in this view</Text></View>
      </View>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search reference, customer or status" style={styles.search} returnKeyType="search" />
      </View>
      <ScrollView horizontal style={[styles.filterScroll, styles.periodFilterScroll]} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {periodFilters.map((period) => <Pressable key={period.key} accessibilityRole="button" accessibilityState={{ selected: periodFilter === period.key }} onPress={() => setPeriodFilter(period.key)} style={[styles.filterChip, periodFilter === period.key && styles.filterChipActive]}><Text style={[styles.filterText, periodFilter === period.key && styles.filterTextActive]}>{period.label}</Text></Pressable>)}
      </ScrollView>
      <ScrollView horizontal style={styles.filterScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {statusFilters.map((status) => <Pressable key={status} accessibilityRole="button" accessibilityState={{ selected: statusFilter === status }} onPress={() => setStatusFilter(status)} style={[styles.filterChip, status === 'ALL' && styles.filterChipAll, statusFilter === status && styles.filterChipActive]}><Text numberOfLines={1} style={[styles.filterText, statusFilter === status && styles.filterTextActive]}>{status === 'ALL' ? 'ALL STATUSES' : status}</Text></Pressable>)}
      </ScrollView>
      <View style={styles.summaryRow}>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>Sales</Text><Text style={styles.summaryValue}>{amount(salesTotal, currency)}</Text></View>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>Collected</Text><Text style={styles.summaryValue}>{amount(paidTotal, currency)}</Text></View>
        <View style={styles.summaryCard}><Text style={styles.summaryLabel}>On account</Text><Text style={styles.summaryValue}>{amount(receivablesTotal, currency)}</Text></View>
      </View>
      {loading ? <LoadingState label="Loading orders" variant="list" itemType="order" count={5} /> : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={filtered.length ? styles.list : styles.emptyList}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          ListEmptyComponent={<View style={styles.empty}><View style={[styles.emptyIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={24} color={iconTileColors.foreground(colors.primaryForeground)} /></View><Text style={styles.emptyTitle}>{query||statusFilter!=='ALL'||periodFilter!=='all'?'No matching records':'No sales or orders yet'}</Text><Text style={styles.emptyText}>Sales from the POS and connected channels will appear here.</Text></View>}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => void openDetails(item)}
              onLongPress={() => { if (item.status !== 'PAID') beginEdit(item); }}
              delayLongPress={380}
              accessibilityHint={`Tap for ${recordLabel(item)} details or press and hold to edit`}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            >
              <View style={[styles.orderIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
              <View style={styles.orderInfo}>
                <Text style={styles.orderNo} numberOfLines={1}>{item.reference_id || `${recordLabel(item) === 'sale' ? 'Sale' : 'Order'} ${item.id.slice(0, 8)}`}</Text>
                <Text style={styles.meta} numberOfLines={1}>{customerName(item.customer) || 'Walk-in customer'} · {dateLabel(item.created_at)}</Text>
                <View style={styles.badges}><Text style={[styles.status, item.status === 'PAID' && (isDark ? styles.statusPaid : styles.statusPaidLight)]}>{item.status}</Text><Text style={styles.payment}>{item.payment_method || 'Payment pending'}</Text></View>
              </View>
              <View style={styles.rowActions}>
                <Text style={styles.amount}>{amount(item.total_amount, currency)}</Text>
                {item.status === 'DEBT'
                  ? <Pressable accessibilityRole="button" accessibilityLabel={`Open receivables for ${item.reference_id ?? item.id.slice(0, 8)}`} onPress={openReceivables} hitSlop={8} style={[styles.editButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="wallet-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>
                  : item.status !== 'PAID' && <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${recordLabel(item)} ${item.reference_id ?? item.id.slice(0, 8)}`} onPress={() => beginEdit(item)} hitSlop={8} style={[styles.editButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="create-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
              </View>
            </Pressable>
          )}
        />
      )}
      {selected ? (
        <Modal visible transparent animationType="slide" onRequestClose={closeDetails}>
          <View style={styles.backdrop}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss ${recordLabel(selected)} details`} onPress={closeDetails} style={StyleSheet.absoluteFill} />
            <View style={styles.sheet}>
              <View style={styles.sheetHandle} />
              <View style={styles.sheetHeader}>
                <View style={{ flex: 1 }}><Text style={styles.sheetTitle}>{editing ? `Edit ${recordLabel(selected)}` : `${recordLabel(selected)[0].toUpperCase()}${recordLabel(selected).slice(1)} details`}</Text><Text style={styles.sheetSubtitle}>{selected.reference_id || selected.id.slice(0, 8)}</Text></View>
                {!editing && selected.status === 'DEBT' && <Pressable onPress={openReceivables} style={styles.sheetEdit}><Ionicons name="wallet-outline" size={18} color={colors.primaryForeground} /><Text style={styles.sheetEditText}>Receivables</Text></Pressable>}
                {!editing && selected.status !== 'PAID' && selected.status !== 'DEBT' && <Pressable onPress={() => beginEdit(selected)} style={styles.sheetEdit}><Ionicons name="create-outline" size={18} color={colors.primaryForeground} /><Text style={styles.sheetEditText}>Edit</Text></Pressable>}
                <Pressable onPress={closeDetails} accessibilityLabel="Close order details" style={[styles.close, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="close" size={20} color={iconTileColors.foreground(colors.muted)} /></Pressable>
              </View>
              {editing ? (
                <ScrollView contentContainerStyle={styles.editContent}>
                  <Text style={styles.fieldLabel}>{recordLabel(selected).replace(/^./, (letter) => letter.toUpperCase())} status</Text>
                  <View style={styles.options}>{statuses.filter((status) => status !== 'PAID' || selected.status === 'PENDING').map((status) => <Option key={status} label={status} selected={editStatus === status} onPress={() => setEditStatus(status)} />)}</View>
                  <Text style={styles.fieldLabel}>Payment method</Text>
                  <View style={styles.options}>{paymentMethods.map((method) => <Option key={method} label={method} selected={editPayment === method} onPress={() => setEditPayment(method)} />)}</View>
                  <View style={styles.actions}>
                    <Pressable onPress={() => setEditing(false)} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>
                    <Pressable disabled={saving} onPress={() => void saveOrder()} style={[styles.save, saving && styles.disabled]}><Text style={styles.saveText}>{saving ? 'Saving…' : 'Save changes'}</Text></Pressable>
                  </View>
                </ScrollView>
              ) : (
                <ScrollView contentContainerStyle={styles.detailsContent}>
                  <View style={styles.totalCard}><Text style={styles.totalLabel}>{recordLabel(selected).replace(/^./, (letter) => letter.toUpperCase())} total</Text><Text style={styles.totalValue}>{amount(selected.total_amount, currency)}</Text><Text style={styles.totalMeta}>{selected.status} · {selected.payment_method || 'Payment not recorded'}</Text></View>
                  <View style={styles.detailGrid}>
                    <Detail label="Customer" value={customerName(selected.customer) || 'Walk-in customer'} />
                    <Detail label="Branch" value={selected.branch_name || 'Main'} />
                    <Detail label="Created" value={dateLabel(selected.created_at)} />
                    <Detail label="Paid" value={selected.paid_at ? dateLabel(selected.paid_at) : 'Not paid'} />
                    <Detail label="Subtotal" value={amount(selected.subtotal, currency)} />
                    <Detail label="Tax / discount" value={`${amount(selected.tax, currency)} / ${amount(selected.discount, currency)}`} />
                    <Detail label="Sale source" value={sourceLabel(selected.source_channel || selected.sales_channel || 'POS')} />
                  </View>
                  <Text style={styles.itemsTitle}>Items</Text>
                  {linesLoading ? <LoadingState label={`Loading ${recordLabel(selected)} items`} variant="list" itemType="line" count={3} /> : lines.length ? lines.map((line) => (
                    <View key={line.id} style={styles.line}>
                      <View style={{ flex: 1 }}><Text style={styles.lineName}>{line.product_name || 'Product'}</Text><Text style={styles.lineMeta}>{line.quantity} × {amount(line.unit_price, currency)}</Text></View>
                      <Text style={styles.lineAmount}>{amount(line.subtotal, currency)}</Text>
                    </View>
                  )) : <Text style={styles.emptyItems}>No item details available.</Text>}
                </ScrollView>
              )}
            </View>
          </View>
        </Modal>
      ) : null}
    </SafeAreaView>
  );
}

function Option({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable onPress={onPress} style={[styles.option, selected && styles.optionSelected]}><Text style={[styles.optionText, selected && styles.optionTextSelected]}>{label}</Text></Pressable>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <View style={styles.detail}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue} numberOfLines={2}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 65, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 20, justifyContent: 'center' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  subtitle: { fontSize: 12, color: colors.muted, marginTop: 3 },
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
  list: { padding: 14, gap: 9, paddingBottom: 32 },
  emptyList: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  card: { minHeight: 88, borderRadius: 17, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardPressed: { opacity: 0.8 },
  orderIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  orderInfo: { flex: 1, minWidth: 0 },
  orderNo: { color: colors.text, fontSize: 13, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 10, marginTop: 4 },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  status: { color: colors.warning, backgroundColor: colors.warningSoft, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, overflow: 'hidden', fontSize: 9, fontWeight: '700' },
  statusPaid: { color: colors.success, backgroundColor: colors.successSoft },
  statusPaidLight: { color: colors.primary, backgroundColor: colors.brandSurfaceSecondary },
  payment: { color: colors.muted, fontSize: 9 },
  rowActions: { alignItems: 'flex-end', gap: 7 },
  amount: { color: colors.text, fontSize: 12, fontWeight: '700' },
  editButton: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  empty: { alignItems: 'center', paddingHorizontal: 20 },
  emptyIcon: { width: 54, height: 54, borderRadius: 18, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 14 },
  emptyText: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 6 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  sheet: { maxHeight: '90%', paddingHorizontal: 18, paddingTop: 10, paddingBottom: 16, backgroundColor: colors.surfaceElevated, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginBottom: 14 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  sheetTitle: { color: colors.text, fontSize: 20, fontWeight: '700' },
  sheetSubtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  sheetEdit: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 34, borderRadius: 11, backgroundColor: colors.primarySoft },
  sheetEditText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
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
  editContent: { gap: 10, paddingBottom: 10 },
  fieldLabel: { color: colors.text, fontSize: 12, fontWeight: '700', marginTop: 4 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  option: { minHeight: 34, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  optionSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  optionText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  optionTextSelected: { color: colors.primaryForeground },
  actions: { flexDirection: 'row', gap: 9, marginTop: 4 },
  cancel: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.card },
  cancelText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  save: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primary },
  saveText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.65 },
});
