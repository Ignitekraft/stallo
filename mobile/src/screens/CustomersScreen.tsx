import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon as Ionicons } from '../AppIcon';
import { router } from 'expo-router';
import { supabase } from '../supabase';
import { useAuth } from '../auth';
import { getNativeWorkspace } from '../workspace';
import { hasNativePermission } from '../access';
import { colors } from '../theme';
import { LoadingState } from '../LoadingState';
import { AppText as Text, AppTextInput as TextInput } from '../Typography';
import { friendlyErrorMessage } from '../errorHandling';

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
type CustomerDraft = { name: string; email: string; phone: string; phone_whatsapp: string };

const money = (value: number, currency: string) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const prettyDate = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'No recorded visit';

export default function CustomersScreen() {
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
  const [historyLoading, setHistoryLoading] = useState(false);

  const load = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setRows([]);
        return;
      }
      const [createAllowed, editAllowed, deleteAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'customers', 'delete'),
      ]);
      setCanCreate(createAllowed);
      setCanEdit(editAllowed);
      setCanDelete(deleteAllowed);
      const { data, error } = await supabase
        .from('customers')
        .select('id,name,email,phone,phone_whatsapp,total_spent,balance,last_visit,created_at')
        .eq('organization_id', workspace.organizationId)
        .order('name')
        .limit(300);
      if (error) throw error;
      setRows((data ?? []) as Customer[]);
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
    setSelected(customer);
    setEditing(false);
    setHistory([]);
    if (!organizationId) return;
    setHistoryLoading(true);
    const { data, error } = await supabase
      .from('orders')
      .select('id,reference_id,total_amount,status,created_at')
      .eq('organization_id', organizationId)
      .eq('customer_id', customer.id)
      .order('created_at', { ascending: false })
      .limit(5);
    if (error) {
      console.error('Could not load customer purchase history:', error);
      Alert.alert('Purchase history unavailable', friendlyErrorMessage(error, 'We couldn’t load this customer’s purchase history.'));
    } else {
      setHistory((data ?? []) as Purchase[]);
    }
    setHistoryLoading(false);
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
    if (!draft.name.trim()) {
      Alert.alert('Name required', 'Enter a customer name before saving.');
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

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.backButton} hitSlop={8}>
          <Ionicons name="chevron-back" size={23} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1 }}><Text style={styles.title}>Customers</Text><Text style={styles.subtitle}>{rows.length} customer{rows.length === 1 ? '' : 's'} in your workspace</Text></View>
        {canCreate && <Pressable accessibilityRole="button" accessibilityLabel="Add customer" onPress={beginCreate} style={styles.addButton}><Ionicons name="add" size={23} color={colors.onPrimary} /></Pressable>}
      </View>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder="Search name, email or phone" style={styles.search} returnKeyType="search" />
      </View>
      {loading ? <LoadingState label="Loading customers" variant="list" itemType="customer" count={5} /> : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          contentContainerStyle={filtered.length ? styles.list : styles.emptyList}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          ListEmptyComponent={<View style={styles.empty}><View style={styles.emptyIcon}><Ionicons name="people-outline" size={24} color={colors.primaryForeground} /></View><Text style={styles.emptyTitle}>{query ? 'No matching customers' : 'Your customers will appear here'}</Text><Text style={styles.emptyText}>Customer profiles are added during sales and can be updated at any time.</Text></View>}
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
                {Number(item.balance) > 0 && <Text style={styles.balance}>{money(item.balance, currency)} due</Text>}
                {canEdit && <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} onPress={() => beginEdit(item)} hitSlop={8} style={styles.editButton}>
                  <Ionicons name="create-outline" size={19} color={colors.primaryForeground} />
                </Pressable>}
                <Ionicons name="chevron-forward" size={17} color={colors.muted} />
              </View>
            </Pressable>
          )}
        />
      )}

      <Modal visible={!!selected || creating} transparent animationType="slide" onRequestClose={() => { setSelected(null); setCreating(false); setEditing(false); }}>
        <View style={styles.backdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss customer details" onPress={() => setSelected(null)} style={StyleSheet.absoluteFill} />
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>{creating ? 'Add customer' : editing ? 'Edit customer' : selected?.name}</Text>
                {!editing && !creating && <Text style={styles.sheetSubtitle}>Customer profile and recent activity</Text>}
              </View>
              {!editing && !creating && selected && canEdit && <Pressable onPress={() => beginEdit(selected)} style={styles.sheetEdit}><Ionicons name="create-outline" size={18} color={colors.primaryForeground} /><Text style={styles.sheetEditText}>Edit</Text></Pressable>}
              {!editing && !creating && selected && canDelete && <Pressable onPress={() => deleteCustomer()} style={styles.sheetEdit}><Ionicons name="trash-outline" size={17} color={colors.danger} /></Pressable>}
              <Pressable onPress={() => { setSelected(null); setCreating(false); setEditing(false); }} accessibilityLabel="Close customer details" style={styles.close}><Ionicons name="close" size={20} color={colors.muted} /></Pressable>
            </View>
            {editing || creating ? (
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
                data={history}
                keyExtractor={(item) => item.id}
                ListHeaderComponent={
                  <View>
                    <View style={styles.detailGrid}>
                      <Detail label="Lifetime spend" value={money(selected.total_spent, currency)} />
                      <Detail label="Outstanding" value={money(selected.balance, currency)} />
                      <Detail label="Last visit" value={prettyDate(selected.last_visit)} />
                      <Detail label="Email" value={selected.email || 'Not provided'} />
                      <Detail label="Phone" value={selected.phone || 'Not provided'} />
                      <Detail label="WhatsApp" value={selected.phone_whatsapp || 'Not provided'} />
                    </View>
                    <Text style={styles.historyTitle}>Recent orders</Text>
                    {historyLoading && <LoadingState label="Loading purchase history" variant="list" itemType="order" count={3} />}
                  </View>
                }
                ListEmptyComponent={!historyLoading ? <Text style={styles.historyEmpty}>No linked orders yet.</Text> : null}
                renderItem={({ item }) => (
                  <View style={styles.purchase}>
                    <View style={styles.purchaseIcon}><Ionicons name="receipt-outline" size={16} color={colors.primaryForeground} /></View>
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

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 65, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 10 },
  backButton: { width: 34, height: 40, alignItems: 'flex-start', justifyContent: 'center' },
  addButton: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  subtitle: { fontSize: 12, color: colors.muted, marginTop: 3 },
  searchWrap: { height: 48, margin: 14, marginBottom: 4, paddingHorizontal: 13, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 9 },
  search: { flex: 1, fontSize: 14, color: colors.text },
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
  historyTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginBottom: 8 },
  historyEmpty: { color: colors.muted, fontSize: 12, textAlign: 'center', paddingVertical: 20 },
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
