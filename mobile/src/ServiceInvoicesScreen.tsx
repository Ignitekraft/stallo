import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';

type InvoiceStatus = 'draft' | 'pending' | 'partial' | 'paid' | 'cancelled';
type InvoiceItem = { description: string; quantity: number; unit_price: number; amount: number };
type Invoice = {
  id: string;
  customer_name: string;
  customer_email: string | null;
  status: InvoiceStatus;
  total_amount: number;
  paid_amount: number;
  due_at: string | null;
  created_at: string;
  service_invoice_items: InvoiceItem[] | null;
};
type Filter = 'all' | 'outstanding' | 'overdue' | InvoiceStatus;
const filters: Filter[] = ['all', 'outstanding', 'overdue', 'pending', 'partial', 'paid', 'draft', 'cancelled'];
const label: Record<Filter, string> = {
  all: 'All invoices', outstanding: 'Outstanding', overdue: 'Past due',
  pending: 'Pending', partial: 'Partial', paid: 'Paid', draft: 'Draft', cancelled: 'Cancelled',
};

const isOverdue = (invoice: Invoice) => invoice.status !== 'paid' && invoice.status !== 'cancelled'
  && invoice.status !== 'draft' && Boolean(invoice.due_at)
  && new Date(invoice.due_at as string).getTime() < Date.now();

export default function ServiceInvoicesScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [canRecordPayment, setCanRecordPayment] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<Invoice | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setInvoices([]);
        setCanRecordPayment(false);
        return;
      }
      setCanRecordPayment(await hasNativePermission(user.id, workspace.organizationId, 'receivables', 'approve'));
      const { data, error } = await supabase.from('service_invoices')
        .select('id,customer_name,customer_email,status,total_amount,paid_amount,due_at,created_at,service_invoice_items(description,quantity,unit_price,amount)')
        .eq('organization_id', workspace.organizationId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      setInvoices((data ?? []) as Invoice[]);
    } catch (error) {
      console.error('Could not load service invoices:', error);
      Alert.alert('Could not load invoices', friendlyErrorMessage(error, 'We couldn’t load service invoices.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return invoices.filter((invoice) => {
      const matchesTerm = !term || `${invoice.id} ${invoice.customer_name} ${invoice.customer_email ?? ''} ${(invoice.service_invoice_items ?? []).map((item) => item.description).join(' ')}`.toLowerCase().includes(term);
      const outstanding = invoice.status === 'pending' || invoice.status === 'partial';
      const matchesFilter = filter === 'all' || (filter === 'outstanding' && outstanding) || (filter === 'overdue' && isOverdue(invoice)) || invoice.status === filter;
      return matchesTerm && matchesFilter;
    });
  }, [invoices, query, filter]);

  const paidTotal = invoices.reduce((sum, invoice) => sum + Number(invoice.paid_amount || 0), 0);
  const outstandingTotal = invoices.filter((invoice) => ['pending', 'partial'].includes(invoice.status))
    .reduce((sum, invoice) => sum + Math.max(0, Number(invoice.total_amount) - Number(invoice.paid_amount || 0)), 0);
  const overdueCount = invoices.filter(isOverdue).length;
  const formatMoney = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const recordCashPayment = async (invoice: Invoice) => {
    if (!organizationId || !canRecordPayment) {
      Alert.alert('Permission required', 'You need receivables payment approval to record a payment.');
      return;
    }
    if (!['pending', 'partial'].includes(invoice.status)) {
      Alert.alert('Payment unavailable', 'Draft and cancelled invoices cannot receive payments.');
      return;
    }
    setBusy(true);
    try {
      const { data: order, error: orderError } = await supabase.from('orders')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('reference_id', invoice.id)
        .eq('sales_channel', 'SERVICE')
        .limit(1)
        .maybeSingle();
      if (orderError) throw orderError;
      if (!order) throw new Error('This invoice has no linked service order. Refresh the invoice or contact your administrator.');

      const { data: debt, error: debtError } = await supabase.from('customer_debts')
        .select('id,remaining_balance')
        .eq('organization_id', organizationId)
        .eq('order_id', order.id)
        .maybeSingle();
      if (debtError) throw debtError;
      if (!debt) throw new Error('This invoice has no linked receivable.');
      const remaining = Number(debt.remaining_balance);
      if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('This invoice has no remaining balance to collect.');

      const { error } = await supabase.rpc('record_debt_payment', {
        _debt_id: debt.id,
        _amount: remaining,
        _payment_method: 'CASH',
        _notes: `Payment recorded from service invoice ${invoice.id}`,
      });
      if (error) throw error;
      setSelected(null);
      await load();
      Alert.alert('Payment recorded', `Cash payment of ${formatMoney(remaining)} was recorded against the invoice.`);
    } catch (error) {
      console.error('Could not record service invoice payment:', error);
      Alert.alert('Could not record payment', friendlyErrorMessage(error, 'The invoice payment could not be recorded.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.appBar}>
        <AppBackButton accessibilityLabel="Back to More" onPress={() => router.replace('/(tabs)/more')} style={styles.appBarBack} />
        <View style={styles.appBarCopy}>
          <Text numberOfLines={1} style={styles.appBarTitle}>Service invoices</Text>
          <Text numberOfLines={1} style={styles.appBarSubtitle}>Billing and payment follow-up</Text>
        </View>
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(invoice) => invoice.id}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListHeaderComponent={
          <View>
            <View style={styles.stats}>
              <Stat label="Collected" value={formatMoney(paidTotal)} />
              <Stat label="Open invoice value" value={formatMoney(outstandingTotal)} />
              <Stat label="Past due" value={`${overdueCount}`} />
            </View>
            <TextInput value={query} onChangeText={setQuery} placeholder="Search invoice, customer, or service" style={styles.search} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
              {filters.map((item) => <Pressable key={item} onPress={() => setFilter(item)} style={[styles.filter, filter === item && styles.filterSelected]}><Text style={[styles.filterText, filter === item && styles.filterTextSelected]}>{label[item]}</Text></Pressable>)}
            </ScrollView>
          </View>
        }
        ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{loading ? 'Loading invoices…' : 'No invoices in this view'}</Text><Text style={styles.muted}>{loading ? 'Please wait.' : invoices.length ? 'Try another search or filter.' : 'Invoices are created from service bookings and completed jobs.'}</Text></View>}
        renderItem={({ item }) => {
          const due = Math.max(0, Number(item.total_amount) - Number(item.paid_amount || 0));
          return (
            <View style={styles.card}>
              <View style={styles.cardTop}>
                <View style={styles.flex}>
                  <Text style={styles.customer}>{item.customer_name}</Text>
                  <Text style={styles.muted}>Invoice #{item.id.slice(0, 8)} · {new Date(item.created_at).toLocaleDateString()}</Text>
                </View>
                <View style={[styles.badge, item.status === 'paid' && styles.badgePaid, isOverdue(item) && styles.badgeOverdue]}><Text style={styles.badgeText}>{isOverdue(item) ? 'Past due' : item.status}</Text></View>
              </View>
              {(item.service_invoice_items ?? []).map((line, index) => <Text key={`${line.description}-${index}`} style={styles.line} numberOfLines={1}>{line.description} · ×{Number(line.quantity)}</Text>)}
              <View style={styles.moneyRow}><Text style={styles.muted}>Total</Text><Text style={styles.amount}>{formatMoney(Number(item.total_amount))}</Text></View>
              <View style={styles.moneyRow}><Text style={styles.muted}>Paid · remaining</Text><Text style={styles.moneyDetail}>{formatMoney(Number(item.paid_amount || 0))} · {formatMoney(due)}</Text></View>
              <Text style={styles.muted}>Due {item.due_at ? new Date(item.due_at).toLocaleDateString() : 'date not set'}</Text>
              <View style={styles.actions}>
                <Pressable onPress={() => setSelected(item)} style={styles.secondaryButton}><Text style={styles.secondaryText}>Details</Text></Pressable>
                {['pending', 'partial'].includes(item.status) && <Pressable disabled={!canRecordPayment || busy} onPress={() => void recordCashPayment(item)} style={[styles.primaryButton, (!canRecordPayment || busy) && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Recording…' : 'Record cash payment'}</Text></Pressable>}
              </View>
            </View>
          );
        }}
      />
      <Modal visible={Boolean(selected)} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        {selected && <View style={styles.overlay}>
          <View style={styles.modal}>
            <View style={styles.cardTop}><Text style={styles.modalTitle}>Invoice details</Text><Pressable onPress={() => setSelected(null)}><Ionicons name="close" size={22} color={colors.text} /></Pressable></View>
            <Text style={styles.customer}>{selected.customer_name}</Text>
            <Text style={styles.muted}>#{selected.id}</Text>
            {selected.customer_email ? <Text style={styles.muted}>{selected.customer_email}</Text> : null}
            <ScrollView style={styles.items}>
              {(selected.service_invoice_items ?? []).map((item, index) => <View key={`${item.description}-${index}`} style={styles.itemRow}><Text style={styles.line}>{item.description} × {Number(item.quantity)}</Text><Text style={styles.line}>{formatMoney(Number(item.amount))}</Text></View>)}
            </ScrollView>
            <View style={styles.moneyRow}><Text style={styles.amount}>Total</Text><Text style={styles.amount}>{formatMoney(Number(selected.total_amount))}</Text></View>
            <View style={styles.moneyRow}><Text style={styles.muted}>Remaining</Text><Text style={styles.amount}>{formatMoney(Math.max(0, Number(selected.total_amount) - Number(selected.paid_amount || 0)))}</Text></View>
            {['pending', 'partial'].includes(selected.status) && <Pressable disabled={!canRecordPayment || busy} onPress={() => void recordCashPayment(selected)} style={[styles.primaryButton, (!canRecordPayment || busy) && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Recording…' : 'Record cash payment'}</Text></Pressable>}
          </View>
        </View>}
      </Modal>
    </SafeAreaView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <View style={styles.stat}><Text style={styles.statLabel}>{label}</Text><Text style={styles.statValue} numberOfLines={1}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  appBar: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: colors.card },
  appBarBack: { width: 40, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  appBarCopy: { flex: 1, minWidth: 0 },
  appBarTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  appBarSubtitle: { color: colors.muted, fontSize: 11, marginTop: 2 },
  content: { padding: 18, paddingBottom: 36, gap: 12 },
  stats: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  stat: { flex: 1, minHeight: 75, justifyContent: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 10, borderWidth: 1, borderColor: colors.border },
  statLabel: { color: colors.muted, fontSize: 10 },
  statValue: { color: colors.text, fontSize: 14, fontWeight: '800', marginTop: 5 },
  search: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, color: colors.text, paddingHorizontal: 13, minHeight: 44 },
  filters: { gap: 8, paddingVertical: 12 },
  filter: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8 },
  filterSelected: { backgroundColor: colors.primary },
  filterText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  filterTextSelected: { color: colors.onPrimary },
  card: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14, gap: 9 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  flex: { flex: 1 },
  customer: { color: colors.text, fontSize: 16, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 12, marginTop: 4 },
  badge: { borderRadius: 14, backgroundColor: colors.warningSoft, paddingHorizontal: 9, paddingVertical: 6 },
  badgePaid: { backgroundColor: colors.successSoft },
  badgeOverdue: { backgroundColor: colors.dangerSoft },
  badgeText: { color: colors.text, fontSize: 11, fontWeight: '700', textTransform: 'capitalize' },
  line: { color: colors.text, fontSize: 12 },
  moneyRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  amount: { color: colors.text, fontSize: 14, fontWeight: '800' },
  moneyDetail: { color: colors.text, fontSize: 12, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 3 },
  primaryButton: { backgroundColor: colors.primary, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 11, flex: 1, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  secondaryButton: { borderColor: colors.border, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
  empty: { alignItems: 'center', padding: 30, backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 20 },
  modal: { maxHeight: '85%', backgroundColor: colors.card, borderRadius: 18, padding: 18, gap: 10 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800', flex: 1 },
  items: { maxHeight: 240, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 8 },
  itemRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 9 },
});
