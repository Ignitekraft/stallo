import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppBackButton, AppIcon as Ionicons } from '../AppIcon';
import { router } from 'expo-router';
import { supabase } from '../supabase';
import { useAuth } from '../auth';
import { getNativeWorkspace } from '../workspace';
import { hasNativePermission } from '../access';
import { colors, useIconTileColors } from '../theme';
import { LoadingState } from '../LoadingState';
import { AppText as Text, AppTextInput as TextInput } from '../Typography';
import { friendlyErrorMessage } from '../errorHandling';
import { shareCsv } from '../shareCsv';

type Customer = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  phone_whatsapp: string | null;
  total_spent: number;
  balance: number;
  last_visit: string | null;
  created_at: string;
};
type Purchase = { id: string; reference_id: string | null; total_amount: number; status: string; created_at: string };
type CustomerDebt = { id: string; total_debt: number; remaining_balance: number; status: string; created_at: string };
type CustomerDraft = { name: string; email: string; phone: string; phone_whatsapp: string };
type DebtPaymentMethod = 'CASH' | 'TRANSFER' | 'CARD' | 'POS';

const debtPaymentMethods: DebtPaymentMethod[] = ['CASH', 'TRANSFER', 'CARD', 'POS'];

const money = (value: number, currency: string) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const prettyDate = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'No recorded visit';

export default function CustomersScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [rows, setRows] = useState<Customer[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<Customer | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CustomerDraft>({ name: '', email: '', phone: '', phone_whatsapp: '' });
  const [saving, setSaving] = useState(false);
  const [canCreate, setCanCreate] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [history, setHistory] = useState<Purchase[]>([]);
  const [customerDebts, setCustomerDebts] = useState<CustomerDebt[]>([]);
  const [paymentDebt, setPaymentDebt] = useState<CustomerDebt | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<DebtPaymentMethod>('CASH');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [canView, setCanView] = useState(false);
  const [canViewBalances, setCanViewBalances] = useState(false);
  const [canRecordDebtPayments, setCanRecordDebtPayments] = useState(false);
  const [canViewOrders, setCanViewOrders] = useState(false);
  const [debtByCustomer, setDebtByCustomer] = useState<Record<string, number>>({});
  const historyRequest = useRef(0);

  const load = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setRows([]);
        setCanView(false);
        setCanCreate(false);
        setCanEdit(false);
        setCanDelete(false);
        setCanViewBalances(false);
        setCanRecordDebtPayments(false);
        setCanViewOrders(false);
        setDebtByCustomer({});
        return;
      }
      const [viewAllowed, createAllowed, editAllowed, deleteAllowed, receivablesAllowed, receivablesApproveAllowed, posAllowed, ordersAllowed, endOfDayAllowed, accountingAllowed, financialsAllowed, profitabilityAllowed, serviceInvoicesAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'delete'),
        hasNativePermission(user.id, workspace.organizationId, 'receivables', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'receivables', 'approve'),
        hasNativePermission(user.id, workspace.organizationId, 'pos', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'orders', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'accounting', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'financials', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'profitability', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'service_invoices', 'view'),
      ]);
      setCanView(viewAllowed);
      setCanCreate(createAllowed);
      setCanEdit(editAllowed);
      setCanDelete(deleteAllowed);
      const canReadBalances = receivablesAllowed || posAllowed;
      setCanViewBalances(canReadBalances);
      setCanRecordDebtPayments(receivablesApproveAllowed);
      setCanViewOrders(ordersAllowed || posAllowed || endOfDayAllowed || accountingAllowed || financialsAllowed || profitabilityAllowed || serviceInvoicesAllowed);
      if (!viewAllowed) {
        setRows([]);
        setDebtByCustomer({});
        return;
      }
      const loadedCustomers: Customer[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase
          .from('customers')
          .select('id,name,email,phone,phone_whatsapp,total_spent,balance,last_visit,created_at')
          .eq('organization_id', workspace.organizationId)
          .order('name')
          .range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as Customer[];
        loadedCustomers.push(...page);
        if (page.length < 1000) break;
      }
      const balances: Record<string, number> = {};
      if (canReadBalances) {
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await supabase.from('customer_debts')
            .select('customer_id,remaining_balance,status')
            .eq('organization_id', workspace.organizationId)
            .range(offset, offset + 999);
          if (error) throw error;
          const page = data ?? [];
          for (const debt of page) {
            if (['OPEN', 'PARTIAL'].includes(debt.status) && Number(debt.remaining_balance) > 0) {
              balances[debt.customer_id] = (balances[debt.customer_id] ?? 0) + Number(debt.remaining_balance || 0);
            }
          }
          if (page.length < 1000) break;
        }
      }
      setRows(loadedCustomers);
      setDebtByCustomer(balances);
    } catch (error) {
      console.error('Could not load customers:', error);
      Alert.alert('Could not load customers', friendlyErrorMessage(error, 'We couldn’t load customers. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { void load(); }, [user?.id]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((item) => `${item.name} ${item.email ?? ''} ${item.phone ?? ''} ${item.phone_whatsapp ?? ''}`.toLowerCase().includes(term));
  }, [rows, query]);

  const openCustomer = async (customer: Customer) => {
    const requestId = ++historyRequest.current;
    setSelected(customer);
    setEditing(false);
    setHistory([]);
    setCustomerDebts([]);
    if (!organizationId || (!canViewOrders && !canViewBalances)) return;
    setHistoryLoading(true);
    try {
      const [ordersResult, debtResult] = await Promise.all([
        canViewOrders
          ? supabase.from('orders')
            .select('id,reference_id,total_amount,status,created_at')
            .eq('organization_id', organizationId)
            .eq('customer_id', customer.id)
            .order('created_at', { ascending: false })
            .limit(3)
          : Promise.resolve({ data: [], error: null }),
        canViewBalances
          ? supabase.from('customer_debts')
            .select('id,total_debt,remaining_balance,status,created_at')
            .eq('organization_id', organizationId)
            .eq('customer_id', customer.id)
            .in('status', ['OPEN', 'PARTIAL'])
            .gt('remaining_balance', 0)
            .order('created_at', { ascending: false })
            .limit(50)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (requestId !== historyRequest.current) return;
      if (ordersResult.error) throw ordersResult.error;
      if (debtResult.error) throw debtResult.error;
      setHistory((ordersResult.data ?? []) as Purchase[]);
      setCustomerDebts((debtResult.data ?? []) as CustomerDebt[]);
    } catch (error) {
      if (requestId !== historyRequest.current) return;
      console.error('Could not load customer activity:', error);
      Alert.alert('Customer activity unavailable', friendlyErrorMessage(error, 'We couldn’t load this customer’s purchase history and receivables.'));
    } finally {
      if (requestId === historyRequest.current) setHistoryLoading(false);
    }
  };

  const openDebtPayment = (debt: CustomerDebt) => {
    if (!canRecordDebtPayments) return;
    setPaymentDebt(debt);
    setPaymentAmount(String(Number(debt.remaining_balance)));
    setPaymentMethod('CASH');
    setPaymentNotes('');
  };

  const recordDebtPayment = async () => {
    if (!organizationId || !selected || !paymentDebt || !canRecordDebtPayments) return;
    const amount = Number(paymentAmount);
    const remaining = Number(paymentDebt.remaining_balance);
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-8 || amount > remaining) {
      Alert.alert('Check payment amount', `Enter an amount greater than zero and no more than ${money(remaining, currency)}.`);
      return;
    }
    setPaymentSaving(true);
    try {
      const { data, error } = await supabase.rpc('record_debt_payment', {
        _debt_id: paymentDebt.id,
        _amount: amount,
        _payment_method: paymentMethod,
        _notes: paymentNotes.trim() || null,
      });
      if (error) throw error;
      const updatedDebt = data as { remaining_balance?: number; status?: string } | null;
      const newRemaining = Math.max(0, Number(updatedDebt?.remaining_balance ?? remaining - amount));
      const newStatus = updatedDebt?.status ?? (newRemaining === 0 ? 'PAID' : 'PARTIAL');
      setCustomerDebts((current) => current.flatMap((debt) => {
        if (debt.id !== paymentDebt.id) return [debt];
        if (newStatus === 'PAID' || newRemaining <= 0) return [];
        return [{ ...debt, remaining_balance: newRemaining, status: newStatus }];
      }));
      setDebtByCustomer((current) => ({
        ...current,
        [selected.id]: Math.max(0, Number(current[selected.id] ?? 0) - (remaining - newRemaining)),
      }));
      setPaymentDebt(null);
      setPaymentNotes('');
      Alert.alert('Payment recorded', `${money(amount, currency)} was applied to ${selected.name}.`);
    } catch (error) {
      console.error('Could not record customer receivable payment:', error);
      Alert.alert('Could not record payment', friendlyErrorMessage(error, 'We couldn’t record this payment. Check the balance before trying again.'));
    } finally {
      setPaymentSaving(false);
    }
  };

  const closeCustomer = () => {
    historyRequest.current += 1;
    setSelected(null);
    setCreating(false);
    setEditing(false);
    setHistoryLoading(false);
    setPaymentDebt(null);
  };

  const viewAllCustomerOrders = () => {
    if (!selected) return;
    const customer = selected;
    closeCustomer();
    router.push({
      pathname: '/workspace/customer-orders',
      params: { customerId: customer.id, customerName: customer.name },
    });
  };

  const beginEdit = (customer: Customer) => {
    if (!canEdit) return;
    setSelected(customer);
    setCreating(false);
    setDraft({ name: customer.name, email: customer.email ?? '', phone: customer.phone ?? '', phone_whatsapp: customer.phone_whatsapp ?? '' });
    setEditing(true);
  };

  const beginCreate = () => {
    setSelected(null);
    setCreating(true);
    setEditing(false);
    setDraft({ name: '', email: '', phone: '', phone_whatsapp: '' });
  };

  const saveCustomer = async () => {
    if (!organizationId || (!selected && !creating)) return;
    if (creating ? !canCreate : !canEdit) {
      Alert.alert('Permission required', `You don’t have permission to ${creating ? 'create' : 'edit'} customers.`);
      return;
    }
    if (!draft.name.trim()) {
      Alert.alert('Name required', 'Enter a customer name before saving.');
      return;
    }
    if (draft.name.trim().length > 120 || draft.email.trim().length > 254 || draft.phone.trim().length > 40 || draft.phone_whatsapp.trim().length > 40) {
      Alert.alert('Check customer details', 'Names can be up to 120 characters, email up to 254, and phone numbers up to 40.');
      return;
    }
    if (draft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
      Alert.alert('Invalid email', 'Enter a valid email address or leave the field blank.');
      return;
    }
    setSaving(true);
    const payload = {
        name: draft.name.trim(),
        email: draft.email.trim() || null,
        phone: draft.phone.trim() || null,
        phone_whatsapp: draft.phone_whatsapp.trim() || null,
    };
    const result = creating
      ? await supabase.from('customers')
        .insert({ ...payload, organization_id: organizationId })
        .select('id,name,email,phone,phone_whatsapp,total_spent,balance,last_visit,created_at')
        .single()
      : await supabase.from('customers')
        .update(payload)
        .eq('organization_id', organizationId)
        .eq('id', selected?.id ?? '')
        .select('id,name,email,phone,phone_whatsapp,total_spent,balance,last_visit,created_at')
        .single();
    setSaving(false);
    const { data, error } = result;
    if (error) {
      console.error(creating ? 'Could not create customer:' : 'Could not update customer:', error);
      Alert.alert('Could not save customer', friendlyErrorMessage(error, 'We couldn’t save this customer. Please try again.'));
      return;
    }
    const updated = data as Customer;
    setRows((current) => creating
      ? [...current, updated].sort((a, b) => a.name.localeCompare(b.name))
      : current.map((item) => item.id === updated.id ? updated : item));
    setSelected(updated);
    setCreating(false);
    setEditing(false);
  };

  const deleteCustomer = async () => {
    if (!organizationId || !selected || !canDelete) return;
    Alert.alert('Delete customer?', `${selected.name} will be removed from this workspace. Related records may prevent deletion.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              const { data, error } = await supabase.from('customers')
                .delete()
                .eq('organization_id', organizationId)
                .eq('id', selected.id)
                .select('id')
                .maybeSingle();
              if (error) throw error;
              if (!data) throw new Error('The customer was not deleted. Check your workspace access and try again.');
              setRows((current) => current.filter((item) => item.id !== selected.id));
              setSelected(null);
            } catch (error) {
              console.error('Could not delete customer:', error);
              Alert.alert('Could not delete customer', friendlyErrorMessage(error, 'Resolve linked records or check your access, then try again.'));
            }
          })();
        },
      },
    ]);
  };

  const openBalanceTotal = Object.values(debtByCustomer).reduce((total, balance) => total + balance, 0);
  const lifetimeSales = rows.reduce((total, customer) => total + Number(customer.total_spent || 0), 0);
  const exportCustomers = async () => {
    try {
      await shareCsv('stallo-customers.csv', [
        ['Name', 'Email', 'Phone', 'WhatsApp', 'Lifetime spend', 'Outstanding balance', 'Last visit', 'Customer since'],
        ...filtered.map((customer) => [
          customer.name,
          customer.email ?? '',
          customer.phone ?? '',
          customer.phone_whatsapp ?? '',
          customer.total_spent,
          canViewBalances ? debtByCustomer[customer.id] ?? 0 : '',
          customer.last_visit ?? '',
          customer.created_at,
        ]),
      ], 'Export customers');
    } catch (error) {
      Alert.alert('Could not export customers', friendlyErrorMessage(error, 'The customer list could not be shared.'));
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.backButton} hitSlop={8} iconSize={23} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Customers</Text><Text style={styles.subtitle}>{rows.length} customer{rows.length === 1 ? '' : 's'} in your workspace</Text></View>
        <View style={styles.headerActions}>
          {canView && <Pressable accessibilityRole="button" accessibilityLabel="Export customers" onPress={() => void exportCustomers()} style={[styles.exportButton, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="download-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
          {canCreate && <Pressable accessibilityRole="button" accessibilityLabel="Add customer" onPress={beginCreate} style={[styles.addButton, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="add" size={23} color={iconTileColors.foreground(colors.onPrimary)} /></Pressable>}
        </View>
      </View>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search name, email or phone" style={styles.search} returnKeyType="search" />
      </View>
      {canView && <View style={styles.metrics}>
        <Metric label="Customers" value={String(rows.length)} />
        <Metric label="Lifetime sales" value={money(lifetimeSales, currency)} />
        <Metric label="Outstanding" value={canViewBalances ? money(openBalanceTotal, currency) : '—'} />
      </View>}
      {loading ? <LoadingState label="Loading customers" variant="list" itemType="customer" count={5} /> : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={filtered.length ? styles.list : styles.emptyList}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          ListEmptyComponent={<View style={styles.empty}><View style={[styles.emptyIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="people-outline" size={24} color={iconTileColors.foreground(colors.primaryForeground)} /></View><Text style={styles.emptyTitle}>{!canView ? 'Customer access required' : query ? 'No matching customers' : 'Your customers will appear here'}</Text><Text style={styles.emptyText}>{!canView ? 'You need Customers view permission to see customer records.' : 'Customer profiles are added during sales and can be updated at any time.'}</Text></View>}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => void openCustomer(item)}
              onLongPress={() => beginEdit(item)}
              delayLongPress={380}
              accessibilityHint="Tap for details or press and hold to edit"
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
            >
              <View style={styles.avatar}><Text style={styles.avatarText}>{item.name.trim().slice(0, 1).toUpperCase()}</Text></View>
              <View style={styles.customerInfo}>
                <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                <Text style={styles.meta} numberOfLines={1}>{item.phone || item.email || 'No contact details'}</Text>
                <Text style={styles.spent}>Lifetime value · {money(item.total_spent, currency)}</Text>
              </View>
              <View style={styles.rowActions}>
                {canViewBalances && Number(debtByCustomer[item.id] ?? 0) > 0 && <Text style={styles.balance}>{money(debtByCustomer[item.id] ?? 0, currency)} due</Text>}
                {canEdit && <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} onPress={() => beginEdit(item)} hitSlop={8} style={[styles.editButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
                  <Ionicons name="create-outline" size={19} color={iconTileColors.foreground(colors.primaryForeground)} />
                </Pressable>}
                <Ionicons name="chevron-forward" size={17} color={colors.muted} />
              </View>
            </Pressable>
          )}
        />
      )}

      <Modal visible={!!selected || creating} transparent animationType="slide" onRequestClose={closeCustomer}>
        <View style={styles.backdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss customer details" onPress={closeCustomer} style={StyleSheet.absoluteFill} />
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>{creating ? 'Add customer' : editing ? 'Edit customer' : selected?.name}</Text>
                {!editing && !creating && <Text style={styles.sheetSubtitle}>Customer profile and recent activity</Text>}
              </View>
              {!editing && !creating && !paymentDebt && selected && canEdit && <Pressable onPress={() => beginEdit(selected)} style={styles.sheetEdit}><Ionicons name="create-outline" size={18} color={colors.primaryForeground} /><Text style={styles.sheetEditText}>Edit</Text></Pressable>}
              {!editing && !creating && !paymentDebt && selected && canDelete && <Pressable onPress={() => deleteCustomer()} style={[styles.sheetEdit, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="trash-outline" size={17} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
              <Pressable onPress={closeCustomer} accessibilityLabel="Close customer details" style={[styles.close, { backgroundColor: iconTileColors.background(colors.card) }]}><Ionicons name="close" size={20} color={iconTileColors.foreground(colors.muted)} /></Pressable>
            </View>
            {paymentDebt ? (
              <View style={styles.paymentForm}>
                <View>
                  <Text style={styles.historyTitle}>Record payment</Text>
                  <Text style={styles.purchaseMeta}>Remaining balance: {money(paymentDebt.remaining_balance, currency)}</Text>
                </View>
                <TextInput value={paymentAmount} onChangeText={setPaymentAmount} keyboardType="decimal-pad" placeholder="Payment amount" style={styles.input} />
                <Text style={styles.fieldLabel}>Payment method</Text>
                <View style={styles.paymentMethods}>
                  {debtPaymentMethods.map((method) => (
                    <Pressable
                      key={method}
                      accessibilityRole="button"
                      accessibilityState={{ selected: paymentMethod === method }}
                      onPress={() => setPaymentMethod(method)}
                      style={[styles.paymentMethod, paymentMethod === method && styles.paymentMethodSelected]}
                    >
                      <Text style={[styles.paymentMethodText, paymentMethod === method && styles.paymentMethodTextSelected]}>{method}</Text>
                    </Pressable>
                  ))}
                </View>
                <Text style={styles.fieldLabel}>Notes (optional)</Text>
                <TextInput value={paymentNotes} onChangeText={setPaymentNotes} placeholder="Add a note" style={styles.input} />
                <View style={styles.paymentActions}>
                  <Pressable disabled={paymentSaving} onPress={() => setPaymentDebt(null)} style={styles.paymentCancel}>
                    <Text style={styles.paymentCancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable disabled={paymentSaving} onPress={() => void recordDebtPayment()} style={[styles.recordPaymentButton, paymentSaving && styles.disabled]}>
                    <Text style={styles.recordPaymentText}>{paymentSaving ? 'Recording…' : 'Record payment'}</Text>
                  </Pressable>
                </View>
              </View>
            ) : editing || creating ? (
              <View style={styles.form}>
                <Field label="Name" value={draft.name} onChangeText={(name) => setDraft((current) => ({ ...current, name }))} />
                <Field label="Email" value={draft.email ?? ''} onChangeText={(email) => setDraft((current) => ({ ...current, email }))} keyboardType="email-address" />
                <Field label="Phone" value={draft.phone ?? ''} onChangeText={(phone) => setDraft((current) => ({ ...current, phone }))} keyboardType="phone-pad" />
                <Field label="WhatsApp" value={draft.phone_whatsapp ?? ''} onChangeText={(phone_whatsapp) => setDraft((current) => ({ ...current, phone_whatsapp }))} keyboardType="phone-pad" />
                <View style={styles.actions}>
                  <Pressable onPress={() => { if (creating) setCreating(false); else setEditing(false); }} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>
                  <Pressable disabled={saving} onPress={() => void saveCustomer()} style={[styles.save, saving && styles.disabled]}><Text style={styles.saveText}>{saving ? 'Saving…' : creating ? 'Create customer' : 'Save changes'}</Text></Pressable>
                </View>
              </View>
            ) : selected ? (
              <FlatList
                key={selected.id}
                data={history}
                keyExtractor={(item) => item.id}
                showsVerticalScrollIndicator={false}
                ListHeaderComponent={
                  <View>
                    <View style={styles.detailGrid}>
                      <Detail label="Lifetime spend" value={money(selected.total_spent, currency)} />
                      {canViewBalances && <Detail label="Outstanding" value={money(debtByCustomer[selected.id] ?? 0, currency)} />}
                      <Detail label="Last visit" value={prettyDate(selected.last_visit)} />
                      <Detail label="Email" value={selected.email || 'Not provided'} />
                      <Detail label="Phone" value={selected.phone || 'Not provided'} />
                      <Detail label="WhatsApp" value={selected.phone_whatsapp || 'Not provided'} />
                    </View>
                    {canViewBalances && <View style={styles.debtSection}>
                      <Text style={styles.historyTitle}>Receivables</Text>
                      {customerDebts.length === 0 && !historyLoading
                        ? <Text style={styles.historyEmpty}>No open receivables.</Text>
                        : customerDebts.map((debt) => <View key={debt.id} style={styles.debtRow}>
                          <View style={styles.debtInfo}>
                            <Text style={styles.purchaseTitle}>{money(debt.total_debt, currency)} original</Text>
                            <Text style={styles.purchaseMeta}>{prettyDate(debt.created_at)} · {debt.status}</Text>
                            {canRecordDebtPayments && debt.status !== 'PAID' && Number(debt.remaining_balance) > 0 && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Record payment for ${money(debt.remaining_balance, currency)} outstanding`}
                                onPress={() => openDebtPayment(debt)}
                                style={styles.debtPaymentButton}
                              >
                                <Ionicons name="wallet-outline" size={14} color={colors.onPrimary} />
                                <Text style={styles.debtPaymentText}>Record payment</Text>
                              </Pressable>
                            )}
                          </View>
                          <Text style={styles.balance}>{money(debt.remaining_balance, currency)} due</Text>
                        </View>)}
                    </View>}
                    {canViewOrders && (
                      <View style={styles.historyHeader}>
                        <Text style={styles.historyTitle}>Recent orders</Text>
                        <Pressable accessibilityRole="button" onPress={viewAllCustomerOrders} style={styles.viewAllButton}>
                          <Text style={styles.viewAllText}>View all</Text>
                        </Pressable>
                      </View>
                    )}
                    {!canViewOrders && <Text style={styles.historyEmpty}>Order history access is not enabled for this account.</Text>}
                    {historyLoading && <LoadingState label="Loading customer activity" variant="list" itemType="order" count={3} />}
                  </View>
                }
                ListEmptyComponent={!historyLoading && canViewOrders ? <Text style={styles.historyEmpty}>No linked orders yet.</Text> : null}
                renderItem={({ item }) => (
                  <View style={styles.purchase}>
                    <View style={[styles.purchaseIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={16} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
                    <View style={{ flex: 1 }}><Text style={styles.purchaseTitle}>{item.reference_id || `Order ${item.id.slice(0, 8)}`}</Text><Text style={styles.purchaseMeta}>{prettyDate(item.created_at)} · {item.status}</Text></View>
                    <Text style={styles.purchaseAmount}>{money(item.total_amount, currency)}</Text>
                  </View>
                )}
              />
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Field({ label, value, onChangeText, keyboardType }: { label: string; value: string; onChangeText: (value: string) => void; keyboardType?: 'email-address' | 'phone-pad' }) {
  return <View style={styles.field}><Text style={styles.fieldLabel}>{label}</Text><TextInput value={value} onChangeText={onChangeText} keyboardType={keyboardType} autoCapitalize={keyboardType === 'email-address' ? 'none' : 'sentences'} style={styles.input} placeholder={`Enter ${label.toLowerCase()}`} /></View>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <View style={styles.detail}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue} numberOfLines={2}>{value}</Text></View>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <View style={styles.metric}><Text style={styles.metricValue} numberOfLines={1}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 65, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  addButton: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  exportButton: { width: 38, height: 38, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  subtitle: { fontSize: 12, color: colors.muted, marginTop: 3 },
  searchWrap: { height: 48, margin: 14, marginBottom: 4, paddingHorizontal: 13, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 9 },
  search: { flex: 1, fontSize: 14, color: colors.text },
  metrics: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 4 },
  metric: { flex: 1, minWidth: 0, padding: 10, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricValue: { color: colors.text, fontSize: 12, fontWeight: '700' },
  metricLabel: { color: colors.muted, fontSize: 9, marginTop: 4 },
  list: { padding: 14, gap: 9, paddingBottom: 32 },
  emptyList: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  card: { minHeight: 88, borderRadius: 17, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 11 },
  cardPressed: { opacity: 0.8 },
  avatar: { width: 44, height: 44, borderRadius: 15, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.primaryForeground, fontSize: 17, fontWeight: '700' },
  customerInfo: { flex: 1, minWidth: 0 },
  name: { color: colors.text, fontSize: 14, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 11, marginTop: 3 },
  spent: { color: colors.muted, fontSize: 10, marginTop: 6 },
  rowActions: { alignItems: 'flex-end', gap: 5 },
  balance: { color: colors.danger, fontSize: 10, fontWeight: '600' },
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
  detailGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 },
  detail: { width: '48%', minHeight: 64, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 10 },
  detailLabel: { color: colors.muted, fontSize: 10, fontWeight: '500' },
  detailValue: { color: colors.text, fontSize: 12, fontWeight: '600', marginTop: 6 },
  paymentForm: { gap: 10, paddingBottom: 8 },
  paymentActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  paymentCancel: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.card },
  paymentCancelText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  paymentMethods: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  paymentMethod: { height: 32, paddingHorizontal: 11, justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  paymentMethodSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  paymentMethodText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  paymentMethodTextSelected: { color: colors.primaryForeground },
  recordPaymentButton: { flex: 1, minHeight: 46, marginTop: 6, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primary },
  recordPaymentText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  historyHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  viewAllButton: { minHeight: 30, justifyContent: 'center', paddingHorizontal: 2 },
  viewAllText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
  historyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginBottom: 8 },
  historyEmpty: { color: colors.muted, fontSize: 12, textAlign: 'center', paddingVertical: 20 },
  debtSection: { marginBottom: 14 },
  debtRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  debtInfo: { flex: 1, minWidth: 0 },
  debtPaymentButton: { minHeight: 30, flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5, marginTop: 7, paddingHorizontal: 9, borderRadius: 9, backgroundColor: colors.primary },
  debtPaymentText: { color: colors.onPrimary, fontSize: 10, fontWeight: '700' },
  purchase: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  purchaseIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  purchaseTitle: { color: colors.text, fontSize: 12, fontWeight: '600' },
  purchaseMeta: { color: colors.muted, fontSize: 10, marginTop: 3 },
  purchaseAmount: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  form: { gap: 9, paddingBottom: 8 },
  field: { gap: 5 },
  fieldLabel: { color: colors.text, fontSize: 11, fontWeight: '600' },
  input: { height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 12, color: colors.text, fontSize: 13 },
  actions: { flexDirection: 'row', gap: 9, marginTop: 8 },
  cancel: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.card },
  cancelText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  save: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primary },
  saveText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.65 },
});
