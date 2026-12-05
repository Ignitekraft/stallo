import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';
import { shareCsv } from './shareCsv';

type Service = {
  id: string;
  name: string;
  description: string | null;
  category_id: string | null;
  duration_minutes: number;
  price: number;
  active: boolean;
  service_categories?: { name: string } | null;
};
type Category = { id: string; name: string };
type Draft = { name: string; description: string; categoryId: string; duration: string; price: string };
const emptyDraft: Draft = { name: '', description: '', categoryId: '', duration: '60', price: '' };

export default function ServicesScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [services, setServices] = useState<Service[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [canCreate, setCanCreate] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canView, setCanView] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState<Service | null>(null);
  const [formVisible, setFormVisible] = useState(false);
  const [categoryName, setCategoryName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setServices([]);
        setCategories([]);
        return;
      }
      const [viewAllowed, createAllowed, editAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'services', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'services', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'services', 'edit'),
      ]);
      setCanView(viewAllowed);
      setCanCreate(createAllowed);
      setCanEdit(editAllowed);
      if (!viewAllowed) {
        setServices([]);
        setCategories([]);
        return;
      }
      const [categoryResult, serviceResult] = await Promise.all([
        supabase.from('service_categories').select('id,name').eq('organization_id', workspace.organizationId).order('name'),
        (async () => {
          const rows: Service[] = [];
          for (let offset = 0; ; offset += 1000) {
            const result = await supabase.from('services')
              .select('id,name,description,category_id,duration_minutes,price,active,service_categories(name)')
              .eq('organization_id', workspace.organizationId)
              .order('name')
              .range(offset, offset + 999);
            if (result.error) throw result.error;
            const page = (result.data ?? []).map((service) => ({
              ...service,
              service_categories: Array.isArray(service.service_categories)
                ? service.service_categories[0] ?? null
                : service.service_categories ?? null,
            })) as Service[];
            rows.push(...page);
            if (page.length < 1000) break;
          }
          return rows;
        })(),
      ]);
      if (categoryResult.error) throw categoryResult.error;
      setCategories((categoryResult.data ?? []) as Category[]);
      setServices(serviceResult);
    } catch (error) {
      console.error('Could not load service catalog:', error);
      Alert.alert('Could not load services', friendlyErrorMessage(error, 'We couldn’t load the service catalog. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return services.filter((service) => {
      const matchesTerm = !term || `${service.name} ${service.description ?? ''} ${service.service_categories?.name ?? ''}`.toLowerCase().includes(term);
      const matchesCategory = selectedCategory === 'all' || service.category_id === selectedCategory;
      const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? service.active : !service.active);
      return matchesTerm && matchesCategory && matchesStatus;
    });
  }, [services, query, selectedCategory, statusFilter]);

  const openNew = () => {
    setEditing(null);
    setDraft(emptyDraft);
    setFormVisible(true);
  };

  const openEdit = (service: Service) => {
    setEditing(service);
    setDraft({
      name: service.name,
      description: service.description ?? '',
      categoryId: service.category_id ?? '',
      duration: String(service.duration_minutes),
      price: String(service.price),
    });
    setFormVisible(true);
  };

  const saveService = async () => {
    if (!organizationId || (editing ? !canEdit : !canCreate)) return;
    const duration = Number(draft.duration);
    const price = Number(draft.price);
    if (!draft.name.trim()) {
      Alert.alert('Service name required', 'Enter a name for this service.');
      return;
    }
    if (!Number.isFinite(duration) || duration < 1 || !Number.isInteger(duration) || !Number.isFinite(price) || price < 0) {
      Alert.alert('Check service values', 'Duration must be a positive whole number and price must be non-negative.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        category_id: draft.categoryId || null,
        duration_minutes: duration,
        price,
      };
      const result = editing
        ? await supabase.from('services').update(payload).eq('organization_id', organizationId).eq('id', editing.id)
        : await supabase.from('services').insert({ ...payload, organization_id: organizationId, active: true });
      if (result.error) throw result.error;
      setFormVisible(false);
      await load();
    } catch (error) {
      console.error('Could not save service:', error);
      Alert.alert('Could not save service', friendlyErrorMessage(error, 'The service could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (service: Service) => {
    if (!organizationId || !canEdit) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('services').update({ active: !service.active })
        .eq('organization_id', organizationId).eq('id', service.id);
      if (error) throw error;
      await load();
    } catch (error) {
      console.error('Could not update service status:', error);
      Alert.alert('Could not update service', friendlyErrorMessage(error, 'The service status could not be changed.'));
    } finally {
      setSaving(false);
    }
  };

  const addCategory = async () => {
    if (!organizationId || !canCreate || !categoryName.trim()) {
      Alert.alert('Category name required', 'Enter a name before adding a category.');
      return;
    }
    setCategoryBusy(true);
    try {
      const { data, error } = await supabase.from('service_categories')
        .insert({ organization_id: organizationId, name: categoryName.trim() })
        .select('id,name')
        .single();
      if (error) throw error;
      const category = data as Category;
      setCategories((current) => [...current, category].sort((a, b) => a.name.localeCompare(b.name)));
      setDraft((current) => ({ ...current, categoryId: category.id }));
      setCategoryName('');
    } catch (error) {
      console.error('Could not add service category:', error);
      Alert.alert('Could not add category', friendlyErrorMessage(error, 'The category could not be created.'));
    } finally {
      setCategoryBusy(false);
    }
  };

  const formatMoney = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const activeCount = services.filter((service) => service.active).length;
  const averageMinutes = activeCount
    ? Math.round(services.filter((service) => service.active).reduce((total, service) => total + Number(service.duration_minutes), 0) / activeCount)
    : 0;
  const exportServices = async () => {
    try {
      await shareCsv('stallo-services.csv', [
        ['Service', 'Category', 'Description', 'Duration (minutes)', `Price (${currency})`, 'Status'],
        ...filtered.map((service) => [
          service.name,
          service.service_categories?.name ?? '',
          service.description ?? '',
          service.duration_minutes,
          service.price,
          service.active ? 'Active' : 'Paused',
        ]),
      ], 'Export services');
    } catch (error) {
      Alert.alert('Could not export services', friendlyErrorMessage(error, 'The service catalog could not be shared.'));
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Services</Text><Text style={styles.subtitle}>Menu, delivery time, and pricing</Text></View>
        {canView && <Pressable accessibilityLabel="Export services" onPress={() => void exportServices()} style={styles.export}><Ionicons name="download-outline" size={19} color={colors.primaryForeground} /></Pressable>}
        {canCreate && <Pressable onPress={openNew} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="add" size={23} color={iconTileColors.foreground(colors.onPrimary)} /></Pressable>}
      </View>
      <View style={styles.searchWrap}><Ionicons name="search" size={17} color={colors.muted} /><TextInput value={query} onChangeText={setQuery} placeholder="Search services" style={styles.search} /></View>
      <View style={styles.stats}>
        <View style={styles.stat}><Text style={styles.statValue}>{services.length}</Text><Text style={styles.statLabel}>Services</Text></View>
        <View style={styles.stat}><Text style={styles.statValue}>{activeCount}</Text><Text style={styles.statLabel}>Active</Text></View>
        <View style={styles.stat}><Text style={styles.statValue}>{averageMinutes} min</Text><Text style={styles.statLabel}>Avg. duration</Text></View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
        {[
          { id: 'all', name: 'All categories' },
          ...categories,
        ].map((category) => <Pressable key={category.id} onPress={() => setSelectedCategory(category.id)} style={[styles.chip, selectedCategory === category.id && styles.chipActive]}><Text style={styles.chipText}>{category.name}</Text></Pressable>)}
      </ScrollView>
      <View style={styles.statusFilters}>
        {(['all', 'active', 'paused'] as const).map((value) => <Pressable key={value} onPress={() => setStatusFilter(value)} style={[styles.chip, statusFilter === value && styles.chipActive]}><Text style={styles.chipText}>{value === 'all' ? 'All statuses' : value}</Text></Pressable>)}
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListEmptyComponent={loading ? <Text style={styles.empty}>Loading services…</Text> : !canView ? <Text style={styles.empty}>You need services view permission to see the catalog.</Text> : <Text style={styles.empty}>{query || selectedCategory !== 'all' || statusFilter !== 'all' ? 'No matching services.' : 'No services yet. Add your first service.'}</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={[styles.serviceIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="construct" size={19} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.service_categories?.name ?? 'Uncategorized'} · {item.duration_minutes} min{item.active ? '' : ' · Paused'}</Text>
              {item.description ? <Text style={styles.description} numberOfLines={2}>{item.description}</Text> : null}
            </View>
            <View style={styles.trailing}>
              <Text style={styles.price}>{formatMoney(Number(item.price))}</Text>
              {canEdit && <View style={styles.actions}>
                <Pressable accessibilityLabel={`Edit ${item.name}`} onPress={() => openEdit(item)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="create-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>
                <Pressable onPress={() => void toggleActive(item)} disabled={saving} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name={item.active ? 'close' : 'checkmark'} size={17} color={iconTileColors.foreground(item.active ? colors.danger : colors.success)} /></Pressable>
              </View>}
            </View>
          </View>
        )}
      />

      <Modal visible={formVisible} transparent animationType="slide" onRequestClose={() => !saving && setFormVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modal}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}><Text style={styles.modalTitle}>{editing ? 'Edit service' : 'Add service'}</Text><Text style={styles.meta}>Set a clear duration and price for your service menu.</Text></View>
              <Pressable onPress={() => setFormVisible(false)} disabled={saving}><Ionicons name="close" size={21} color={colors.muted} /></Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Field label="Service name" value={draft.name} onChangeText={(name) => setDraft((current) => ({ ...current, name }))} placeholder="e.g. Consultation" />
              <Field label="Description" value={draft.description} onChangeText={(description) => setDraft((current) => ({ ...current, description }))} placeholder="What is included?" multiline />
              <Text style={styles.label}>Category</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryList}>
                <Pressable onPress={() => setDraft((current) => ({ ...current, categoryId: '' }))} style={[styles.chip, !draft.categoryId && styles.chipActive]}><Text style={styles.chipText}>None</Text></Pressable>
                {categories.map((category) => <Pressable key={category.id} onPress={() => setDraft((current) => ({ ...current, categoryId: category.id }))} style={[styles.chip, draft.categoryId === category.id && styles.chipActive]}><Text style={styles.chipText}>{category.name}</Text></Pressable>)}
              </ScrollView>
              {canCreate && <View style={styles.categoryAdd}><TextInput value={categoryName} onChangeText={setCategoryName} placeholder="New category" style={[styles.input, { flex: 1 }]} /><Pressable disabled={categoryBusy} onPress={() => void addCategory()} style={styles.smallButton}><Text style={styles.smallButtonText}>{categoryBusy ? 'Adding…' : 'Add category'}</Text></Pressable></View>}
              <View style={styles.twoCol}>
                <Field label="Duration (minutes)" value={draft.duration} onChangeText={(duration) => setDraft((current) => ({ ...current, duration }))} keyboardType="number-pad" />
                <Field label={`Price (${currency})`} value={draft.price} onChangeText={(price) => setDraft((current) => ({ ...current, price }))} keyboardType="decimal-pad" />
              </View>
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable onPress={() => setFormVisible(false)} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable>
              <Pressable onPress={() => void saveService()} disabled={saving} style={[styles.save, saving && styles.disabled]}><Text style={styles.saveText}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add service'}</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Field({ label, value, onChangeText, placeholder, keyboardType, multiline = false }: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  keyboardType?: 'number-pad' | 'decimal-pad';
  multiline?: boolean;
}) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} keyboardType={keyboardType} multiline={multiline} style={[styles.input, multiline && styles.multiline]} /></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 8, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  add: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  export: { width: 38, height: 38, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  searchWrap: { height: 46, margin: 12, marginBottom: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  stats: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingBottom: 4 },
  filters: { gap: 7, paddingHorizontal: 12, paddingVertical: 6 },
  statusFilters: { flexDirection: 'row', gap: 7, paddingHorizontal: 12, paddingBottom: 4 },
  stat: { flex: 1, padding: 11, borderRadius: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  statValue: { color: colors.text, fontSize: 15, fontWeight: '700' },
  statLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  list: { padding: 12, gap: 8, paddingBottom: 35, flexGrow: 1 },
  card: { minHeight: 82, padding: 12, borderRadius: 15, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 10 },
  serviceIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: 14, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 10, marginTop: 3 },
  description: { color: colors.secondaryText, fontSize: 11, marginTop: 5 },
  trailing: { alignItems: 'flex-end', gap: 5 },
  price: { color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 5 },
  iconButton: { width: 30, height: 30, borderRadius: 9, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  empty: { padding: 30, color: colors.muted, textAlign: 'center', fontSize: 13 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modal: { maxHeight: '90%', padding: 18, paddingBottom: 25, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: colors.surfaceElevated },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 12, gap: 10 },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  field: { flex: 1, gap: 5, marginTop: 9 },
  label: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 7 },
  input: { minHeight: 44, paddingHorizontal: 11, paddingVertical: 9, borderRadius: 11, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 13 },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  categoryList: { gap: 7, paddingVertical: 8 },
  chip: { paddingHorizontal: 10, minHeight: 31, justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  chipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  chipText: { color: colors.text, fontSize: 10, fontWeight: '600' },
  categoryAdd: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 5 },
  smallButton: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.primarySoft },
  smallButtonText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '700' },
  twoCol: { flexDirection: 'row', gap: 9 },
  modalActions: { flexDirection: 'row', gap: 9, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancel: { flex: 1, minHeight: 45, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  save: { flex: 1.4, minHeight: 45, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primary },
  saveText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.5 },
});
