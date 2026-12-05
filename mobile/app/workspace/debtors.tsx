import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Linking, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { AppBackButton, AppIcon as Ionicons } from '../../src/AppIcon';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { useAuth } from '../../src/auth';
import { colors, useIconTileColors } from '../../src/theme';
import { friendlyErrorMessage } from '../../src/errorHandling';
import { supabase } from '../../src/supabase';
import { getNativeWorkspace } from '../../src/workspace';
import { LoadingState } from '../../src/LoadingState';

type Customer = { name: string; phone: string | null; email: string | null };
type Debt = {
  id: string;
  customer_id: string;
  order_id: string | null;
  total_debt: number;
  amount_paid: number;
  remaining_balance: number;
  status: string;
  due_date: string | null;
  created_at: string;
  notes: string | null;
  customers: Customer | Customer[] | null;
};
type DebtPayment = { id: string; amount: number; payment_method: string; created_at: string; notes: string | null };
type AgingFilter = 'ALL' | 'CURRENT' | 'OVERDUE_1_30' | 'OVERDUE_31_60' | 'OVERDUE_61_90' | 'OVERDUE_90_PLUS' | 'NO_DUE_DATE';

const statusOptions = [
  { key: 'OPEN_PARTIAL', label: 'Active' },
  { key: 'OPEN', label: 'Open only' },
  { key: 'PARTIAL', label: 'Partial' },
  { key: 'ALL', label: 'All' },
  { key: 'PAID', label: 'Paid' },
];
const agingOptions: { key: AgingFilter; label: string }[] = [
  { key: 'ALL', label: 'Any due date' },
  { key: 'CURRENT', label: 'Not yet due' },
  { key: 'OVERDUE_1_30', label: '1–30 days late' },
  { key: 'OVERDUE_31_60', label: '31–60 days late' },
  { key: 'OVERDUE_61_90', label: '61–90 days late' },
  { key: 'OVERDUE_90_PLUS', label: '90+ days late' },
  { key: 'NO_DUE_DATE', label: 'No due date' },
];
const paymentMethods = ['CASH', 'TRANSFER', 'CARD', 'POS'];

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dayNumber(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function agingBucket(dueDate: string | null): Exclude<AgingFilter, 'ALL'> {
  if (!dueDate) return 'NO_DUE_DATE';
  const overdueDays = dayNumber(localDateKey()) - dayNumber(dueDate);
  if (overdueDays <= 0) return 'CURRENT';
  if (overdueDays <= 30) return 'OVERDUE_1_30';
  if (overdueDays <= 60) return 'OVERDUE_31_60';
  if (overdueDays <= 90) return 'OVERDUE_61_90';
  return 'OVERDUE_90_PLUS';
}

function debtCustomer(debt: Debt): Customer | null {
  return Array.isArray(debt.customers) ? debt.customers[0] ?? null : debt.customers;
}

export default function DebtorsScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [rows, setRows] = useState<Debt[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('OPEN_PARTIAL');
  const [agingFilter, setAgingFilter] = useState<AgingFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeDebt, setActiveDebt] = useState<Debt | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [historyDebt, setHistoryDebt] = useState<Debt | null>(null);
  const [payments, setPayments] = useState<DebtPayment[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [remindingDebtId, setRemindingDebtId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency);
      if (!workspace.organizationId) {
        setRows([]);
        return;
      }
      const allRows: Debt[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('customer_debts')
          .select('id,customer_id,order_id,total_debt,amount_paid,remaining_balance,status,due_date,created_at,notes,customers(name,phone,email)')
          .eq('organization_id', workspace.organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        const page = (data ?? []) as Debt[];
        allRows.push(...page);
        if (page.length < pageSize) break;
        if (allRows.length >= 100_000) throw new Error('Receivables exceeded the 100,000-record safety limit. Narrow the date range before retrying.');
      }
      setRows(allRows);
    } catch (error) {
      console.error('Could not load customer receivables:', error);
      Alert.alert('Receivables unavailable', friendlyErrorMessage(error, 'We couldn’t load customer balances. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const formatAmount = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const totals = useMemo(() => {
    const today = localDateKey();
    const now = dayNumber(today);
    const open = rows.filter((debt) => debt.status !== 'PAID');
    return {
      outstanding: open.reduce((sum, debt) => sum + Number(debt.remaining_balance || 0), 0),
      overdue: open.filter((debt) => debt.due_date && dayNumber(debt.due_date) < now).reduce((sum, debt) => sum + Number(debt.remaining_balance || 0), 0),
      dueSoon: open.filter((debt) => debt.due_date && dayNumber(debt.due_date) >= now && dayNumber(debt.due_date) - now <= 7).reduce((sum, debt) => sum + Number(debt.remaining_balance || 0), 0),
      count: open.length,
    };
  }, [rows]);

  const agingTotals = useMemo(() => {
    const amounts: Record<Exclude<AgingFilter, 'ALL'>, number> = {
      CURRENT: 0,
      OVERDUE_1_30: 0,
      OVERDUE_31_60: 0,
      OVERDUE_61_90: 0,
      OVERDUE_90_PLUS: 0,
      NO_DUE_DATE: 0,
    };
    for (const debt of rows) {
      if (debt.status === 'PAID') continue;
      const bucket = agingBucket(debt.due_date);
      amounts[bucket] += Number(debt.remaining_balance || 0);
    }
    return amounts;
  }, [rows]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter((debt) => {
      const statusMatches = statusFilter === 'ALL' ||
        (statusFilter === 'OPEN_PARTIAL' ? ['OPEN', 'PARTIAL'].includes(debt.status) : debt.status === statusFilter);
      const name = debtCustomer(debt)?.name ?? '';
      const phone = debtCustomer(debt)?.phone ?? '';
      const searchMatches = !term || `${name} ${phone}`.toLowerCase().includes(term);
      const agingMatches = agingFilter === 'ALL' || (debt.status !== 'PAID' && agingBucket(debt.due_date) === agingFilter);
      return statusMatches && searchMatches && agingMatches;
    });
  }, [rows, query, statusFilter, agingFilter]);

  const recordPayment = async () => {
    if (!activeDebt || !organizationId) return;
    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) !== amount * 100 || amount > Number(activeDebt.remaining_balance)) {
      Alert.alert('Check payment amount', `Enter an amount greater than zero and no more than ${formatAmount(activeDebt.remaining_balance)}.`);
      return;
    }
    setPaymentBusy(true);
    try {
      const { error } = await supabase.rpc('record_debt_payment', {
        _debt_id: activeDebt.id,
        _amount: amount,
        _payment_method: paymentMethod,
        _notes: paymentNotes.trim() || null,
      });
      if (error) throw error;
      setActiveDebt(null);
      setPaymentNotes('');
      await load();
      Alert.alert('Payment recorded', `${formatAmount(amount)} was applied to ${debtCustomer(activeDebt)?.name ?? 'the customer balance'}.`);
    } catch (error) {
      console.error('Could not record receivable payment:', error);
      Alert.alert('Could not record payment', friendlyErrorMessage(error, 'We couldn’t record this payment. Check the balance before trying again.'));
    } finally {
      setPaymentBusy(false);
    }
  };

  const openHistory = async (debt: Debt) => {
    setHistoryDebt(debt);
    setPayments([]);
    setHistoryLoading(true);
    try {
      let request = supabase.from('debt_payments')
        .select('id,amount,payment_method,created_at,notes')
        .eq('debt_id', debt.id)
        .order('created_at', { ascending: false });
      if (organizationId) request = request.eq('organization_id', organizationId);
      const { data, error } = await request;
      if (error) throw error;
      setPayments((data ?? []) as DebtPayment[]);
    } catch (error) {
      console.error('Could not load receivable payment history:', error);
      Alert.alert('Payment history unavailable', friendlyErrorMessage(error, 'We couldn’t load this payment history.'));
    } finally {
      setHistoryLoading(false);
    }
  };

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (!FileSystem.cacheDirectory) throw new Error('The device file cache is unavailable.');
      const columns: Array<[string, (debt: Debt) => string]> = [
        ['Customer', (debt) => debtCustomer(debt)?.name ?? ''],
        ['Phone', (debt) => debtCustomer(debt)?.phone ?? ''],
        ['Email', (debt) => debtCustomer(debt)?.email ?? ''],
        ['Total', (debt) => Number(debt.total_debt).toFixed(2)],
        ['Paid', (debt) => Number(debt.amount_paid).toFixed(2)],
        ['Remaining', (debt) => Number(debt.remaining_balance).toFixed(2)],
        ['Status', (debt) => debt.status],
        ['Due date', (debt) => debt.due_date ?? ''],
        ['Notes', (debt) => debt.notes ?? ''],
        ['Order ID', (debt) => debt.order_id ?? ''],
      ];
      const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
      const csv = [
        columns.map(([label]) => quote(label)).join(','),
        ...filtered.map((debt) => columns.map(([, value]) => quote(value(debt))).join(',')),
      ].join('\r\n');
      const uri = `${FileSystem.cacheDirectory}receivables-${localDateKey()}.csv`;
      await FileSystem.writeAsStringAsync(uri, `\uFEFF${csv}`);
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is not available on this device.');
      await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: 'Export receivables' });
    } catch (error) {
      console.error('Could not export receivables:', error);
      Alert.alert('Could not export receivables', friendlyErrorMessage(error, 'The receivables export could not be created.'));
    } finally {
      setExporting(false);
    }
  };

  const shareStatement = async (debt: Debt) => {
    const customer = debtCustomer(debt);
    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character] ?? character);
    const rows = [
      ['Total debt', formatAmount(debt.total_debt)],
      ['Amount paid', formatAmount(debt.amount_paid)],
      ['Remaining balance', formatAmount(debt.remaining_balance)],
      ['Status', debt.status],
      ['Due date', debt.due_date ? new Date(`${debt.due_date}T00:00:00`).toLocaleDateString() : 'No due date'],
    ];
    try {
      const { uri } = await Print.printToFileAsync({
        html: `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font-family:-apple-system,Arial,sans-serif;padding:32px;color:#101010}h1{font-size:22px}p{color:#68736f}.row{display:flex;justify-content:space-between;padding:12px 0;border-bottom:1px solid #dfe5ec}.label{color:#68736f}.value{font-weight:600}</style></head><body><h1>Customer statement</h1><p>${escapeHtml(customer?.name ?? 'Customer')}${customer?.phone ? ` · ${escapeHtml(customer.phone)}` : ''}</p><p>Statement date: ${new Date().toLocaleDateString()}</p>${rows.map(([label, value]) => `<div class="row"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`).join('')}<p>Thank you for your business. Please settle the remaining balance by the due date.</p></body></html>`,
      });
      if (!await Sharing.isAvailableAsync()) throw new Error('Sharing is not available on this device.');
      await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: 'Customer statement' });
    } catch (error) {
      console.error('Could not create receivables statement:', error);
      Alert.alert('Could not create statement', friendlyErrorMessage(error, 'The customer statement could not be created.'));
    }
  };

  const sendEmailReminder = async (debt: Debt) => {
    const customer = debtCustomer(debt);
    if (!organizationId || !customer?.email || remindingDebtId) return;
    setRemindingDebtId(debt.id);
    try {
      const { error } = await supabase.functions.invoke('send-debt-reminder', {
        body: {
          organizationId,
          debtId: debt.id,
          recipientEmail: customer.email,
          customerName: customer.name,
          amountOwed: Number(debt.remaining_balance),
          dueDate: debt.due_date,
        },
      });
      if (error) throw error;
      Alert.alert('Reminder sent', `A balance reminder was emailed to ${customer.email}.`);
    } catch (error) {
      console.error('Could not send receivables email reminder:', error);
      Alert.alert('Could not send reminder', friendlyErrorMessage(error, 'The email reminder could not be sent.'));
    } finally {
      setRemindingDebtId(null);
    }
  };

  const sendWhatsAppReminder = async (debt: Debt) => {
    const customer = debtCustomer(debt);
    const phone = (customer?.phone ?? '').replace(/[^\d]/g, '');
    if (!phone) return;
    const amount = `${currency} ${Number(debt.remaining_balance).toLocaleString()}`;
    const message = `Hi ${customer?.name || 'customer'}, this is a friendly reminder of your outstanding balance of ${amount} at Stallo. Please let us know when you can settle. Thanks!`;
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
    try {
      await Linking.openURL(url);
    } catch (error) {
      console.error('Could not open WhatsApp debt reminder:', error);
      Alert.alert('Could not open WhatsApp', friendlyErrorMessage(error, 'A WhatsApp reminder could not be opened.'));
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Receivables</Text><Text style={styles.subtitle}>Track customer balances and payments</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh receivables" onPress={() => { setRefreshing(true); void load(); }} style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="refresh" size={19} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>
      </View>
      <ScrollView horizontal style={styles.summaryScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.summaryRow}>
        <Summary label="Outstanding" value={formatAmount(totals.outstanding)} note={`${totals.count} open balance${totals.count === 1 ? '' : 's'}`} />
        <Summary label="Overdue" value={formatAmount(totals.overdue)} />
        <Summary label="Due in 7 days" value={formatAmount(totals.dueSoon)} />
      </ScrollView>
      <View style={styles.searchWrap}><Ionicons name="search" size={18} color={colors.muted} /><TextInput value={query} onChangeText={setQuery} placeholder="Search customer or phone" style={styles.search} /></View>
      <View style={styles.filterGroup}>
        <Text style={styles.filterHeading}>Balances</Text>
        <ScrollView horizontal style={styles.filterScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {statusOptions.map((option) => <Filter key={option.key} label={option.label} selected={statusFilter === option.key} onPress={() => setStatusFilter(option.key)} />)}
        </ScrollView>
      </View>
      <View style={styles.filterGroup}>
        <Text style={styles.filterHeading}>Aging breakdown</Text>
        <ScrollView horizontal style={styles.agingScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.agingCards}>
          {agingOptions.map((option) => option.key === 'ALL' ? null : (
            <Pressable key={option.key} accessibilityRole="button" accessibilityState={{ selected: agingFilter === option.key }} onPress={() => setAgingFilter(agingFilter === option.key ? 'ALL' : option.key)} style={[styles.agingCard, agingFilter === option.key && styles.agingCardSelected]}>
              <Text style={[styles.agingLabel, agingFilter === option.key && styles.filterTextSelected]} numberOfLines={1}>{option.label}</Text>
              <Text style={[styles.agingValue, agingFilter === option.key && styles.filterTextSelected]} numberOfLines={1}>{formatAmount(agingTotals[option.key])}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <ScrollView horizontal style={styles.filterScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {agingOptions.map((option) => <Filter key={option.key} label={option.label} selected={agingFilter === option.key} onPress={() => setAgingFilter(option.key)} />)}
        </ScrollView>
      </View>
      <View style={styles.exportRow}>
        <Text style={styles.resultCount}>{loading ? 'Loading balances…' : `${filtered.length} balance${filtered.length === 1 ? '' : 's'}`}</Text>
        <Pressable accessibilityRole="button" disabled={exporting || loading} onPress={() => void exportCsv()} style={[styles.exportButton, (exporting || loading) && styles.disabled]}>
          <Ionicons name="document-outline" size={15} color={colors.primaryForeground} />
          <Text style={styles.historyText}>{exporting ? 'Preparing…' : 'Export CSV'}</Text>
        </Pressable>
      </View>
      {loading ? <LoadingState label="Loading receivables" variant="list" itemType="customer" count={5} /> : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={filtered.length ? styles.list : styles.emptyList}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{query || statusFilter !== 'OPEN_PARTIAL' || agingFilter !== 'ALL' ? 'No matching balances' : 'No open balances'}</Text><Text style={styles.emptyText}>Credit sales and customer payments will appear here.</Text></View>}
          renderItem={({ item }) => {
            const bucket = agingBucket(item.due_date);
            const overdue = bucket.startsWith('OVERDUE');
            return (
              <View style={styles.debtCard}>
                <View style={styles.debtTop}>
                  <View style={[styles.customerIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="people-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
                  <View style={{ flex: 1, minWidth: 0 }}><Text style={styles.customerName} numberOfLines={1}>{debtCustomer(item)?.name ?? 'Customer'}</Text><Text style={styles.customerMeta} numberOfLines={1}>{debtCustomer(item)?.phone ?? debtCustomer(item)?.email ?? 'No contact details'}</Text></View>
                  <Text style={styles.balance}>{formatAmount(item.remaining_balance)}</Text>
                </View>
                <View style={styles.debtMeta}><Text style={styles.status}>{item.status}</Text><Text style={[styles.due, overdue && styles.overdue]}>{item.due_date ? `Due ${new Date(`${item.due_date}T00:00:00`).toLocaleDateString()}` : 'No due date'}</Text></View>
                <View style={styles.debtAmounts}>
                  <Text style={styles.customerMeta}>Total {formatAmount(item.total_debt)} · Paid {formatAmount(item.amount_paid)}</Text>
                </View>
                {item.notes ? <Text style={styles.debtNote} numberOfLines={2}>{item.notes}</Text> : null}
                <View style={styles.actions}>
                  {item.status !== 'PAID' && <Pressable onPress={() => { setActiveDebt(item); setPaymentAmount(String(Number(item.remaining_balance))); setPaymentMethod('CASH'); setPaymentNotes(''); }} style={styles.payButton}><Ionicons name="wallet-outline" size={16} color={colors.onPrimary} /><Text style={styles.payText}>Record payment</Text></Pressable>}
                  <Pressable accessibilityLabel={`View payment history for ${debtCustomer(item)?.name ?? 'customer'}`} onPress={() => void openHistory(item)} style={styles.historyButton}><Ionicons name="receipt-outline" size={16} color={colors.primaryForeground} /><Text style={styles.historyText}>History</Text></Pressable>
                  <Pressable accessibilityLabel={`Create statement for ${debtCustomer(item)?.name ?? 'customer'}`} onPress={() => void shareStatement(item)} style={styles.historyButton}><Ionicons name="document-outline" size={16} color={colors.primaryForeground} /><Text style={styles.historyText}>Statement</Text></Pressable>
                </View>
                {(debtCustomer(item)?.email || debtCustomer(item)?.phone) && <View style={styles.actions}>
                  {debtCustomer(item)?.email && <Pressable disabled={remindingDebtId !== null} onPress={() => void sendEmailReminder(item)} style={[styles.historyButton, remindingDebtId !== null && styles.disabled]}><Ionicons name="mail-outline" size={16} color={colors.primaryForeground} /><Text style={styles.historyText}>{remindingDebtId === item.id ? 'Sending…' : 'Email reminder'}</Text></Pressable>}
                  {debtCustomer(item)?.phone && <Pressable onPress={() => void sendWhatsAppReminder(item)} style={styles.whatsappButton}><Ionicons name="call-outline" size={16} color={colors.success} /><Text style={styles.whatsappText}>WhatsApp</Text></Pressable>}
                </View>}
              </View>
            );
          }}
        />
      )}
      <Modal visible={!!activeDebt} transparent animationType="slide" onRequestClose={() => setActiveDebt(null)}>
        <View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss payment form" onPress={() => setActiveDebt(null)} style={StyleSheet.absoluteFill} /><View style={styles.sheet}>
          <View style={styles.sheetHeader}><View style={{ flex: 1 }}><Text style={styles.sheetTitle}>Record payment</Text><Text style={styles.subtitle}>{activeDebt ? debtCustomer(activeDebt)?.name ?? 'Customer balance' : 'Customer balance'}</Text></View><Pressable onPress={() => setActiveDebt(null)}><Ionicons name="close" size={22} color={colors.muted} /></Pressable></View>
          <Text style={styles.fieldLabel}>Remaining balance: {activeDebt ? formatAmount(activeDebt.remaining_balance) : ''}</Text>
          <TextInput value={paymentAmount} onChangeText={setPaymentAmount} keyboardType="decimal-pad" placeholder="Payment amount" style={styles.input} />
          <Text style={styles.fieldLabel}>Payment method</Text>
          <View style={styles.methodRow}>{paymentMethods.map((method) => <Filter key={method} label={method} selected={paymentMethod === method} onPress={() => setPaymentMethod(method)} />)}</View>
          <Text style={styles.fieldLabel}>Notes (optional)</Text><TextInput value={paymentNotes} onChangeText={setPaymentNotes} placeholder="Add a note" style={styles.input} />
          <Pressable disabled={paymentBusy} onPress={() => void recordPayment()} style={[styles.payButton, styles.submit, paymentBusy && styles.disabled]}><Text style={styles.payText}>{paymentBusy ? 'Recording…' : 'Record payment'}</Text></Pressable>
        </View></View>
      </Modal>
      <Modal visible={!!historyDebt} transparent animationType="slide" onRequestClose={() => setHistoryDebt(null)}>
        <View style={styles.overlay}><Pressable accessibilityRole="button" accessibilityLabel="Dismiss payment history" onPress={() => setHistoryDebt(null)} style={StyleSheet.absoluteFill} /><View style={styles.sheet}>
          <View style={styles.sheetHeader}><View style={{ flex: 1 }}><Text style={styles.sheetTitle}>Payment history</Text><Text style={styles.subtitle}>{historyDebt ? debtCustomer(historyDebt)?.name ?? 'Customer balance' : 'Customer balance'}</Text></View><Pressable onPress={() => setHistoryDebt(null)}><Ionicons name="close" size={22} color={colors.muted} /></Pressable></View>
          {historyLoading ? <LoadingState label="Loading payment history" variant="list" itemType="order" count={3} /> : payments.length ? payments.map((payment) => <View key={payment.id} style={styles.paymentRow}><View style={{ flex: 1 }}><Text style={styles.customerName}>{payment.payment_method.replaceAll('_', ' ')}</Text><Text style={styles.customerMeta}>{new Date(payment.created_at).toLocaleString()}</Text>{payment.notes ? <Text style={styles.paymentNote}>{payment.notes}</Text> : null}</View><Text style={styles.balance}>{formatAmount(payment.amount)}</Text></View>) : <Text style={styles.emptyText}>No payments have been recorded for this balance.</Text>}
        </View></View>
      </Modal>
    </SafeAreaView>
  );
}

function Summary({ label, value, note }: { label: string; value: string; note?: string }) {
  return <View style={styles.summaryCard}><Text style={styles.summaryLabel}>{label}</Text><Text style={styles.summaryValue}>{value}</Text>{note ? <Text style={styles.summaryNote}>{note}</Text> : null}</View>;
}

function Filter({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={[styles.filter, selected && styles.filterSelected]}><Text style={[styles.filterText, selected && styles.filterTextSelected]}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  refresh: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  summaryScroll: { height: 88, flexGrow: 0 },
  summaryRow: { alignItems: 'stretch', gap: 8, paddingHorizontal: 14, paddingVertical: 5 },
  summaryCard: { width: 155, minHeight: 76, justifyContent: 'center', padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  summaryLabel: { color: colors.muted, fontSize: 11, fontWeight: '500' },
  summaryValue: { color: colors.text, fontSize: 17, fontWeight: '700', marginTop: 4 },
  summaryNote: { color: colors.muted, fontSize: 9, marginTop: 3 },
  searchWrap: { height: 46, marginHorizontal: 14, marginBottom: 2, paddingHorizontal: 12, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 13 },
  filterGroup: { gap: 3 },
  filterHeading: { color: colors.muted, fontSize: 10, fontWeight: '700', paddingHorizontal: 15 },
  filterScroll: { height: 36, flexGrow: 0 },
  agingScroll: { height: 60, flexGrow: 0 },
  filters: { alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 2 },
  filter: { height: 30, paddingHorizontal: 11, justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  filterSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  filterText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  filterTextSelected: { color: colors.primaryForeground },
  agingCards: { alignItems: 'stretch', gap: 7, paddingHorizontal: 14, paddingVertical: 3 },
  agingCard: { width: 124, height: 54, justifyContent: 'center', gap: 3, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  agingCardSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  agingLabel: { color: colors.muted, fontSize: 9, fontWeight: '600' },
  agingValue: { color: colors.text, fontSize: 12, fontWeight: '700' },
  exportRow: { minHeight: 34, marginHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  resultCount: { color: colors.muted, fontSize: 11 },
  exportButton: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 9, backgroundColor: colors.primarySoft },
  list: { padding: 14, gap: 9, paddingBottom: 32 },
  emptyList: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  empty: { alignItems: 'center' },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  emptyText: { color: colors.muted, fontSize: 11, lineHeight: 17, textAlign: 'center', marginTop: 5 },
  debtCard: { padding: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, gap: 2 },
  debtTop: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  customerIcon: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primarySoft },
  customerName: { color: colors.text, fontSize: 12, fontWeight: '700' },
  customerMeta: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 3 },
  balance: { color: colors.text, fontSize: 13, fontWeight: '700' },
  debtMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 },
  debtAmounts: { marginTop: 5 },
  debtNote: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 3 },
  status: { color: colors.warning, backgroundColor: colors.warningSoft, paddingHorizontal: 7, paddingVertical: 4, borderRadius: 7, overflow: 'hidden', fontSize: 9, fontWeight: '700' },
  due: { color: colors.muted, fontSize: 10 },
  overdue: { color: colors.danger },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  payButton: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 11, backgroundColor: colors.primary },
  payText: { color: colors.onPrimary, fontSize: 10, fontWeight: '700' },
  historyButton: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 11, backgroundColor: colors.primarySoft },
  historyText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '600' },
  whatsappButton: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.successSoft },
  whatsappText: { color: colors.success, fontSize: 10, fontWeight: '600' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  sheet: { maxHeight: '85%', padding: 18, paddingBottom: 28, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: colors.surfaceElevated, gap: 10 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 5 },
  sheetTitle: { color: colors.text, fontSize: 19, fontWeight: '700' },
  fieldLabel: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 5 },
  input: { minHeight: 46, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 13 },
  methodRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  submit: { minHeight: 46, marginTop: 6 },
  disabled: { opacity: 0.6 },
  paymentRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  paymentNote: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 2 },
});
