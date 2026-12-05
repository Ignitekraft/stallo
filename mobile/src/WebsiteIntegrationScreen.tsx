import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';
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

type Integration = {
  id: string;
  organization_id: string;
  website_name: string;
  website_url: string;
  api_base_url: string;
  sync_products: boolean;
  sync_orders: boolean;
  product_sync_direction: string;
  inventory_deduction_branches: string[] | null;
  status: 'active' | 'inactive' | 'error';
  last_sync: string | null;
  error_message: string | null;
  created_at: string;
};
type Draft = {
  website_name: string;
  website_url: string;
  api_base_url: string;
  api_key: string;
  webhook_secret: string;
  sync_products: boolean;
  sync_orders: boolean;
  inventory_deduction_branches: string[];
};
const columns = 'id,organization_id,website_name,website_url,api_base_url,sync_products,sync_orders,product_sync_direction,inventory_deduction_branches,status,last_sync,error_message,created_at';
const newDraft = (): Draft => ({
  website_name: '', website_url: '', api_base_url: '', api_key: '', webhook_secret: '',
  sync_products: true, sync_orders: true, inventory_deduction_branches: [],
});

function validHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export default function WebsiteIntegrationScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [formVisible, setFormVisible] = useState(false);
  const [editing, setEditing] = useState<Integration | null>(null);
  const [draft, setDraft] = useState<Draft>(newDraft());
  const [plan, setPlan] = useState('free');

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      if (!workspace.organizationId) {
        setIntegrations([]);
        setBranches([]);
        setCanCreate(false);
        setCanEdit(false);
        setCanDelete(false);
        return;
      }
      const [createPermission, editPermission, deletePermission, organizationResult, integrationResult, branchResult] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'website_sync', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'website_sync', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'website_sync', 'delete'),
        supabase.from('organizations').select('plan').eq('id', workspace.organizationId).maybeSingle(),
        supabase.from('website_integrations').select(columns).eq('organization_id', workspace.organizationId).order('created_at', { ascending: false }),
        supabase.from('branches').select('name').eq('organization_id', workspace.organizationId).order('name'),
      ]);
      if (organizationResult.error) throw organizationResult.error;
      if (integrationResult.error) throw integrationResult.error;
      if (branchResult.error) throw branchResult.error;
      const ownerOrManager = workspace.role === 'owner' || workspace.role === 'manager';
      setCanCreate(ownerOrManager && createPermission);
      setCanEdit(ownerOrManager && editPermission);
      setCanDelete(ownerOrManager && deletePermission);
      setPlan(organizationResult.data?.plan ?? 'free');
      setIntegrations((integrationResult.data ?? []) as Integration[]);
      setBranches(((branchResult.data ?? []) as Array<{ name: string }>).map((branch) => branch.name)
        .filter((name) => !['website', 'shop', 'store', 'main'].includes(name.trim().toLowerCase())));
    } catch (error) {
      console.error('Could not load website integrations:', error);
      Alert.alert('Could not load integrations', friendlyErrorMessage(error, 'We couldn’t load website integrations. Pull down to retry.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const metrics = useMemo(() => ({
    websites: integrations.length,
    active: integrations.filter((item) => item.status === 'active').length,
    products: integrations.filter((item) => item.sync_products).length,
    orders: integrations.filter((item) => item.sync_orders).length,
  }), [integrations]);
  const advanced = ['retail', 'enterprise', 'pro', 'premium'].includes(plan.toLowerCase());

  const openNew = () => {
    setEditing(null);
    setDraft(newDraft());
    setFormVisible(true);
  };
  const openEdit = (integration: Integration) => {
    setEditing(integration);
    setDraft({
      website_name: integration.website_name,
      website_url: integration.website_url ?? '',
      api_base_url: integration.api_base_url,
      api_key: '',
      webhook_secret: '',
      sync_products: integration.sync_products,
      sync_orders: integration.sync_orders,
      inventory_deduction_branches: integration.inventory_deduction_branches ?? [],
    });
    setFormVisible(true);
  };

  const save = async () => {
    if (!organizationId || (editing ? !canEdit : !canCreate)) return;
    if (!draft.website_name.trim() || !draft.api_base_url.trim() || (!editing && !draft.api_key.trim())) {
      Alert.alert('Complete integration details', 'Website name and API base URL are required. A new connection also needs an API key.');
      return;
    }
    if (!validHttpUrl(draft.api_base_url) || (draft.website_url.trim() && !validHttpUrl(draft.website_url.trim()))) {
      Alert.alert('Check website URLs', 'Enter valid http or https URLs for the API base and website.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        website_name: draft.website_name.trim(),
        website_url: draft.website_url.trim(),
        api_base_url: draft.api_base_url.trim().replace(/\/+$/, ''),
        sync_products: draft.sync_products,
        sync_orders: draft.sync_orders,
        product_sync_direction: 'tapkobo_to_website',
        inventory_deduction_branches: draft.inventory_deduction_branches,
        ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
        ...(draft.webhook_secret.trim()
          ? { webhook_secret: draft.webhook_secret.trim() }
          : !editing && draft.api_key.trim() ? { webhook_secret: draft.api_key.trim() } : {}),
      };
      const result = editing
        ? await supabase.from('website_integrations').update(payload).eq('organization_id', organizationId).eq('id', editing.id)
        : await supabase.from('website_integrations').insert({ ...payload, organization_id: organizationId, status: 'inactive' });
      if (result.error) throw result.error;
      setFormVisible(false);
      await load();
      Alert.alert(editing ? 'Integration updated' : 'Website connected', editing
        ? 'The website integration settings were saved.'
        : 'The connection is saved inactive. Test the connection before enabling it.');
    } catch (error) {
      console.error('Could not save website integration:', error);
      Alert.alert('Could not save integration', friendlyErrorMessage(error, 'The website integration could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const callIntegrationEndpoint = async (integration: Integration, action: 'status' | 'sync') => {
    const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
    if (!baseUrl || !anonKey) throw new Error('The server connection is not configured in this app build.');
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const token = sessionData.session?.access_token;
    if (!token) throw new Error('Your session expired. Sign in again before continuing.');
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/functions/v1/website-integration/${action}/${integration.id}`, {
      method: action === 'status' ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, apikey: anonKey, 'Content-Type': 'application/json' },
    });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const message = typeof body?.error === 'string' ? body.error : `The integration service returned ${response.status}.`;
      throw new Error(message);
    }
    return body;
  };

  const runAction = async (integration: Integration, action: 'test' | 'sync') => {
    setActingId(integration.id);
    try {
      const result = await callIntegrationEndpoint(integration, action === 'test' ? 'status' : 'sync');
      await load();
      if (action === 'test') {
        Alert.alert('Connection successful', `${integration.website_name} responded successfully.`);
      } else {
        const products = Number(result?.products_synced ?? 0);
        const orders = Number(result?.orders_synced ?? 0);
        Alert.alert('Sync complete', `${products} products and ${orders} orders synchronized.`);
      }
    } catch (error) {
      console.error(`Could not ${action} website integration:`, error);
      Alert.alert(action === 'test' ? 'Connection test failed' : 'Sync failed', friendlyErrorMessage(error, `We couldn’t ${action} this website integration.`));
    } finally {
      setActingId(null);
    }
  };

  const toggleStatus = async (integration: Integration) => {
    if (!organizationId || !canEdit) return;
    setActingId(integration.id);
    try {
      const { error } = await supabase.from('website_integrations').update({
        status: integration.status === 'active' ? 'inactive' : 'active',
      }).eq('organization_id', organizationId).eq('id', integration.id);
      if (error) throw error;
      await load();
    } catch (error) {
      console.error('Could not update integration status:', error);
      Alert.alert('Could not update status', friendlyErrorMessage(error, 'The website integration status could not be changed.'));
    } finally {
      setActingId(null);
    }
  };

  const deleteIntegration = (integration: Integration) => Alert.alert(
    'Delete website connection?',
    `This will remove ${integration.website_name} and its connection settings.`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            if (!organizationId) return;
            setActingId(integration.id);
            try {
              const { data, error } = await supabase.from('website_integrations').delete()
                .eq('organization_id', organizationId).eq('id', integration.id).select('id');
              if (error) throw error;
              if (!data?.length) throw new Error('The connection was not deleted. Check your access and try again.');
              await load();
            } catch (error) {
              console.error('Could not delete website integration:', error);
              Alert.alert('Could not delete connection', friendlyErrorMessage(error, 'The website integration could not be deleted.'));
            } finally {
              setActingId(null);
            }
          })();
        },
      },
    ],
  );

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.appBar}>
        <AppBackButton accessibilityLabel="Back to More" onPress={() => router.replace('/(tabs)/more')} style={styles.appBarBack} />
        <View style={styles.appBarCopy}>
          <Text numberOfLines={1} style={styles.appBarTitle}>Website integration</Text>
          <Text numberOfLines={1} style={styles.appBarSubtitle}>Storefront and synchronization</Text>
        </View>
        {canCreate && <Pressable accessibilityRole="button" accessibilityLabel="Add website integration" onPress={openNew} style={styles.addButton}>
          <Ionicons name="add" size={19} color={colors.onPrimary} />
          <Text style={styles.addText}>Add</Text>
        </Pressable>}
      </View>
      <FlatList
        data={integrations}
        keyExtractor={(integration) => integration.id}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListHeaderComponent={
          <View>
            <View style={styles.metrics}>
              <Metric label="Websites" value={metrics.websites} />
              <Metric label="Active" value={metrics.active} />
              <Metric label="Product sync" value={metrics.products} />
              <Metric label="Order sync" value={metrics.orders} />
            </View>
            {!advanced && <Text style={styles.planNote}>Basic sync is enabled for your {plan} plan. Advanced branch controls are available on supported plans.</Text>}
          </View>
        }
        ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{loading ? 'Loading connections…' : 'No websites connected'}</Text><Text style={styles.muted}>{loading ? 'Please wait.' : 'Add a storefront to configure product and order sync.'}</Text></View>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardTop}>
              <View style={styles.flex}>
                <Text style={styles.name}>{item.website_name}</Text>
                <Text style={styles.muted}>{item.website_url || item.api_base_url}</Text>
              </View>
              <View style={[styles.status, item.status === 'active' && styles.activeStatus, item.status === 'error' && styles.errorStatus]}><Text style={styles.statusText}>{item.status}</Text></View>
            </View>
            <View style={styles.syncFlags}><Text style={styles.flag}>{item.sync_products ? 'Products on' : 'Products off'}</Text><Text style={styles.flag}>{item.sync_orders ? 'Orders on' : 'Orders off'}</Text></View>
            <Text style={styles.muted}>Last sync: {item.last_sync ? new Date(item.last_sync).toLocaleString() : 'Not synchronized yet'}</Text>
            {item.error_message ? <Text style={styles.errorText}>{item.error_message}</Text> : null}
            <View style={styles.actions}>
              <Pressable disabled={actingId === item.id} onPress={() => void runAction(item, 'test')} style={styles.secondaryButton}><Text style={styles.secondaryText}>{actingId === item.id ? 'Working…' : 'Test'}</Text></Pressable>
              <Pressable disabled={actingId === item.id} onPress={() => void runAction(item, 'sync')} style={styles.primaryButton}><Text style={styles.primaryText}>{actingId === item.id ? 'Working…' : 'Sync now'}</Text></Pressable>
            </View>
            {(canEdit || canDelete) && <View style={styles.manageRow}>
              {canEdit && <View style={styles.switchRow}><Text style={styles.muted}>{item.status === 'active' ? 'Enabled' : 'Disabled'}</Text><Switch value={item.status === 'active'} onValueChange={() => void toggleStatus(item)} disabled={actingId === item.id} trackColor={{ false: colors.border, true: colors.primary }} /></View>}
              {canEdit && <Pressable onPress={() => openEdit(item)} style={styles.linkButton}><Text style={styles.linkText}>Edit</Text></Pressable>}
              {canDelete && <Pressable onPress={() => deleteIntegration(item)} style={styles.deleteButton}><Text style={styles.deleteText}>Delete</Text></Pressable>}
            </View>}
          </View>
        )}
      />

      <Modal visible={formVisible} transparent animationType="slide" onRequestClose={() => setFormVisible(false)}>
        <View style={styles.overlay}>
          <ScrollView style={styles.modalScroll} contentContainerStyle={styles.modal}>
            <View style={styles.modalTop}><Text style={styles.modalTitle}>{editing ? 'Edit website' : 'Connect website'}</Text><Pressable onPress={() => setFormVisible(false)}><Ionicons name="close" size={22} color={colors.text} /></Pressable></View>
            <Field label="Website name *" value={draft.website_name} onChangeText={(website_name) => setDraft((current) => ({ ...current, website_name }))} placeholder="e.g. My Store" />
            <Field label="Website URL" value={draft.website_url} onChangeText={(website_url) => setDraft((current) => ({ ...current, website_url }))} placeholder="https://store.example.com" keyboardType="url" />
            <Field label="API base URL *" value={draft.api_base_url} onChangeText={(api_base_url) => setDraft((current) => ({ ...current, api_base_url }))} placeholder="https://api.example.com" keyboardType="url" />
            <Field label={editing ? 'API key (leave blank to keep saved key)' : 'API key *'} value={draft.api_key} onChangeText={(api_key) => setDraft((current) => ({ ...current, api_key }))} placeholder="Paste API key" secureTextEntry />
            <Field label={editing ? 'Webhook secret (optional; blank keeps current)' : 'Webhook secret (optional)'} value={draft.webhook_secret} onChangeText={(webhook_secret) => setDraft((current) => ({ ...current, webhook_secret }))} placeholder="Defaults to API key when creating" secureTextEntry />
            <ToggleRow label="Sync products" description="Send Stallo catalog updates to the storefront." value={draft.sync_products} onChange={(sync_products) => setDraft((current) => ({ ...current, sync_products }))} />
            <ToggleRow label="Sync orders" description="Import website orders into Stallo." value={draft.sync_orders} onChange={(sync_orders) => setDraft((current) => ({ ...current, sync_orders }))} />
            {advanced && <View style={styles.branchSection}>
              <Text style={styles.formLabel}>Stock deduction branches</Text>
              <Text style={styles.muted}>Choose where website orders deduct stock. Leave empty to use automatic branch matching.</Text>
              <BranchChoice name="All branches" value="__ALL__" selected={draft.inventory_deduction_branches.includes('__ALL__')} onChange={() => setDraft((current) => ({ ...current, inventory_deduction_branches: current.inventory_deduction_branches.includes('__ALL__') ? [] : ['__ALL__'] }))} />
              {branches.map((branch) => <BranchChoice key={branch} name={branch} value={branch} selected={draft.inventory_deduction_branches.includes(branch)} onChange={() => setDraft((current) => {
                const withoutAll = current.inventory_deduction_branches.filter((name) => name !== '__ALL__');
                return { ...current, inventory_deduction_branches: withoutAll.includes(branch) ? withoutAll.filter((name) => name !== branch) : [...withoutAll, branch] };
              })} />)}
            </View>}
            <Text style={styles.note}>Connection credentials are never displayed after saving. Enter a replacement only when you need to rotate a key.</Text>
            <View style={styles.modalActions}><Pressable onPress={() => setFormVisible(false)} style={styles.cancelButton}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable disabled={saving} onPress={() => void save()} style={[styles.primaryButton, saving && styles.disabled]}><Text style={styles.primaryText}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Connect website'}</Text></Pressable></View>
          </ScrollView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Field({ label, value, onChangeText, placeholder, secureTextEntry, keyboardType }: { label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; secureTextEntry?: boolean; keyboardType?: 'default' | 'url' }) {
  return <View style={styles.field}><Text style={styles.formLabel}>{label}</Text><TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} secureTextEntry={secureTextEntry} autoCapitalize="none" keyboardType={keyboardType} style={styles.input} /></View>;
}

function ToggleRow({ label, description, value, onChange }: { label: string; description: string; value: boolean; onChange: (value: boolean) => void }) {
  return <View style={styles.toggleRow}><View style={styles.flex}><Text style={styles.formLabel}>{label}</Text><Text style={styles.muted}>{description}</Text></View><Switch value={value} onValueChange={onChange} trackColor={{ false: colors.border, true: colors.primary }} /></View>;
}

function BranchChoice({ name, value, selected, onChange }: { name: string; value: string; selected: boolean; onChange: () => void }) {
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected }} onPress={onChange} style={styles.branchChoice}><View style={[styles.checkbox, selected && styles.checkboxSelected]}>{selected && <Ionicons name="checkmark" size={13} color={colors.onPrimary} />}</View><Text style={styles.branchText}>{name}</Text></Pressable>;
}

function Metric({ label, value }: { label: string; value: number }) {
  return <View style={styles.metric}><Text style={styles.metricValue}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  appBar: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: colors.card },
  appBarBack: { width: 40, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  appBarCopy: { flex: 1, minWidth: 0 },
  appBarTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  appBarSubtitle: { color: colors.muted, fontSize: 11, marginTop: 2 },
  content: { padding: 16, paddingBottom: 36, gap: 12 },
  flex: { flex: 1 },
  addButton: { backgroundColor: colors.primary, borderRadius: 11, paddingHorizontal: 10, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 4 },
  addText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginBottom: 8 },
  metric: { minWidth: '47%', flex: 1, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 10 },
  metricValue: { color: colors.text, fontSize: 19, fontWeight: '800' },
  metricLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  planNote: { color: colors.muted, backgroundColor: colors.backgroundSecondary, padding: 11, borderRadius: 11, fontSize: 11, lineHeight: 16 },
  card: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 13, gap: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  name: { color: colors.text, fontSize: 15, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  status: { backgroundColor: colors.backgroundSecondary, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 5 },
  activeStatus: { backgroundColor: colors.successSoft },
  errorStatus: { backgroundColor: colors.dangerSoft },
  statusText: { color: colors.text, fontSize: 10, fontWeight: '700', textTransform: 'capitalize' },
  syncFlags: { flexDirection: 'row', gap: 7 },
  flag: { color: colors.primaryForeground, backgroundColor: colors.primarySoft, overflow: 'hidden', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 5, fontSize: 10, fontWeight: '600' },
  errorText: { color: colors.danger, backgroundColor: colors.dangerSoft, borderRadius: 9, padding: 9, fontSize: 11 },
  actions: { flexDirection: 'row', gap: 8 },
  primaryButton: { minHeight: 42, flex: 1, justifyContent: 'center', alignItems: 'center', borderRadius: 11, backgroundColor: colors.primary, paddingHorizontal: 12 },
  primaryText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  secondaryButton: { minHeight: 42, minWidth: 76, justifyContent: 'center', alignItems: 'center', borderRadius: 11, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12 },
  secondaryText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  manageRow: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 13, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6 },
  switchRow: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  linkButton: { padding: 7 },
  linkText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  deleteButton: { padding: 7 },
  deleteText: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  empty: { alignItems: 'center', padding: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.55)' },
  modalScroll: { maxHeight: '93%', backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  modal: { padding: 18, paddingBottom: 30, gap: 11 },
  modalTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800' },
  field: { gap: 5 },
  formLabel: { color: colors.text, fontSize: 11, fontWeight: '700' },
  input: { minHeight: 43, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 11, backgroundColor: colors.backgroundSecondary, color: colors.text, fontSize: 13 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  branchSection: { gap: 7, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 11 },
  branchChoice: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  checkboxSelected: { backgroundColor: colors.primary },
  branchText: { color: colors.text, fontSize: 12 },
  note: { color: colors.muted, fontSize: 11, lineHeight: 16, padding: 10, borderRadius: 10, backgroundColor: colors.backgroundSecondary },
  modalActions: { flexDirection: 'row', gap: 8, marginTop: 5 },
  cancelButton: { minHeight: 42, flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
});
