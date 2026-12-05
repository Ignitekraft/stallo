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

type JobStatus = 'booked' | 'confirmed' | 'in_progress' | 'completed' | 'invoiced';
type Job = {
  id: string;
  customer_name: string;
  assigned_staff: string | null;
  status: JobStatus;
  notes: string | null;
  created_at: string;
  services?: { name: string; price: number } | null;
  bookings?: { status: string } | null;
};
type JobDraft = { assigned_staff: string; notes: string };

const statuses: JobStatus[] = ['booked', 'confirmed', 'in_progress', 'completed', 'invoiced'];
const statusLabels: Record<JobStatus, string> = {
  booked: 'Booked',
  confirmed: 'Confirmed',
  in_progress: 'In progress',
  completed: 'Completed',
  invoiced: 'Invoiced',
};

export default function JobsScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<JobStatus | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [canView, setCanView] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState<Job | null>(null);
  const [draft, setDraft] = useState<JobDraft>({ assigned_staff: '', notes: '' });

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setJobs([]);
        setCanEdit(false);
        return;
      }
      const [viewAllowed, editAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'jobs', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'jobs', 'edit'),
      ]);
      setCanView(viewAllowed);
      setCanEdit(editAllowed);
      if (!viewAllowed) {
        setJobs([]);
        return;
      }
      const rows: Job[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from('jobs')
          .select('id,customer_name,assigned_staff,status,notes,created_at,services(name,price),bookings(status)')
          .eq('organization_id', workspace.organizationId)
          .order('created_at', { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []).map((job) => ({
          ...job,
          services: Array.isArray(job.services) ? job.services[0] ?? null : job.services,
          bookings: Array.isArray(job.bookings) ? job.bookings[0] ?? null : job.bookings,
        })) as Job[];
        rows.push(...page);
        if (page.length < 1000) break;
      }
      setJobs(rows.filter((job) => job.bookings?.status !== 'cancelled'));
    } catch (error) {
      console.error('Could not load jobs:', error);
      Alert.alert('Could not load jobs', friendlyErrorMessage(error, 'We couldn’t load the service work queue.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filteredJobs = useMemo(() => {
    const term = query.trim().toLowerCase();
    return jobs.filter((job) => {
      const matchesTerm = !term || `${job.customer_name} ${job.services?.name ?? ''} ${job.assigned_staff ?? ''} ${job.id}`.toLowerCase().includes(term);
      return matchesTerm && (filter === 'all' || job.status === filter);
    });
  }, [jobs, query, filter]);

  const updateStatus = async (job: Job) => {
    if (!organizationId || !canEdit || job.status === 'invoiced') return;
    const nextStatus = statuses[statuses.indexOf(job.status) + 1];
    if (!nextStatus) return;
    if (nextStatus === 'invoiced' && job.status !== 'completed') {
      Alert.alert('Job not complete', 'Complete the work before closing it as invoiced.');
      return;
    }
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const payload = {
        status: nextStatus,
        ...(nextStatus === 'in_progress' ? { started_at: now } : {}),
        ...(nextStatus === 'completed' ? { completed_at: now } : {}),
        updated_at: now,
      };
      const { error } = await supabase.from('jobs').update(payload).eq('id', job.id).eq('organization_id', organizationId);
      if (error) throw error;
      await load();
      if (nextStatus === 'invoiced') {
        Alert.alert('Job closed', 'The booking invoice remains available in Service invoices; this status change does not post or settle it.');
      }
    } catch (error) {
      console.error('Could not update job status:', error);
      Alert.alert('Could not update job', friendlyErrorMessage(error, 'The job status could not be changed.'));
    } finally {
      setBusy(false);
    }
  };

  const openDetails = (job: Job) => {
    setEditing(job);
    setDraft({ assigned_staff: job.assigned_staff ?? '', notes: job.notes ?? '' });
  };

  const saveDetails = async () => {
    if (!organizationId || !editing || !canEdit) return;
    setBusy(true);
    try {
      const { error } = await supabase.from('jobs').update({
        assigned_staff: draft.assigned_staff.trim() || null,
        notes: draft.notes.trim() || null,
        updated_at: new Date().toISOString(),
      }).eq('id', editing.id).eq('organization_id', organizationId);
      if (error) throw error;
      setEditing(null);
      await load();
    } catch (error) {
      console.error('Could not save job details:', error);
      Alert.alert('Could not save job', friendlyErrorMessage(error, 'The job details could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const activeCount = jobs.filter((job) => ['booked', 'confirmed', 'in_progress'].includes(job.status)).length;
  const inProgressCount = jobs.filter((job) => job.status === 'in_progress').length;
  const completedCount = jobs.filter((job) => job.status === 'completed').length;
  const exportJobs = async () => {
    try {
      await shareCsv('stallo-jobs.csv', [
        ['Customer', 'Service', 'Status', 'Assigned staff', 'Created', 'Notes'],
        ...filteredJobs.map((job) => [
          job.customer_name,
          job.services?.name ?? '',
          statusLabels[job.status],
          job.assigned_staff ?? '',
          job.created_at,
          job.notes ?? '',
        ]),
      ], 'Export jobs');
    } catch (error) {
      Alert.alert('Could not export jobs', friendlyErrorMessage(error, 'The job report could not be shared.'));
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.appBar}>
        <AppBackButton accessibilityLabel="Back to More" onPress={() => router.replace('/(tabs)/more')} style={styles.appBarBack} />
        <View style={styles.appBarCopy}>
          <Text numberOfLines={1} style={styles.appBarTitle}>Jobs</Text>
          <Text numberOfLines={1} style={styles.appBarSubtitle}>Service delivery work queue</Text>
        </View>
        {canView && <Pressable accessibilityRole="button" accessibilityLabel="Export filtered jobs" onPress={() => void exportJobs()} style={[styles.appBarAction, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
          <Ionicons name="download-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} />
        </Pressable>}
      </View>
      <FlatList
        data={filteredJobs}
        keyExtractor={(job) => job.id}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListHeaderComponent={
          <View>
            <View style={styles.stats}>
              <Stat label="Active work" value={activeCount} />
              <Stat label="In progress" value={inProgressCount} />
              <Stat label="Ready to invoice" value={completedCount} />
            </View>
            <TextInput value={query} onChangeText={setQuery} placeholder="Search customer, service, or assignee" style={styles.search} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
              {(['all', ...statuses] as const).map((status) => (
                <Pressable key={status} onPress={() => setFilter(status)} style={[styles.filter, filter === status && styles.filterSelected]}>
                  <Text style={[styles.filterText, filter === status && styles.filterTextSelected]}>{status === 'all' ? 'All jobs' : statusLabels[status]}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        }
        ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{loading ? 'Loading jobs…' : !canView ? 'Job view permission required' : 'Your work queue is clear'}</Text><Text style={styles.muted}>{loading ? 'Please wait.' : !canView ? 'Ask an organization owner to grant jobs view access.' : jobs.length ? 'No jobs match these filters.' : 'New bookings automatically create jobs for your team.'}</Text></View>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={styles.flex}>
                <Text style={styles.customer}>{item.customer_name}</Text>
                <Text style={styles.service}>{item.services?.name ?? 'Service'} · {currency}{Number(item.services?.price ?? 0).toLocaleString()}</Text>
                <Text style={styles.muted}>#{item.id.slice(0, 8)} · {new Date(item.created_at).toLocaleDateString()}</Text>
              </View>
              <View style={styles.status}><Text style={styles.statusText}>{statusLabels[item.status]}</Text></View>
            </View>
            <View style={styles.assignee}><Ionicons name="people-outline" size={16} color={colors.muted} /><Text style={styles.muted}>{item.assigned_staff || 'Unassigned'}</Text></View>
            {item.notes ? <Text style={styles.notes} numberOfLines={3}>{item.notes}</Text> : null}
            <View style={styles.actions}>
              <Pressable disabled={!canEdit || busy} onPress={() => openDetails(item)} style={[styles.secondaryButton, !canEdit && styles.disabled]}><Text style={styles.secondaryButtonText}>Job details</Text></Pressable>
              {item.status !== 'invoiced' && (
                <Pressable disabled={!canEdit || busy} onPress={() => void updateStatus(item)} style={[styles.primaryButton, (!canEdit || busy) && styles.disabled]}>
                  <Text style={styles.primaryButtonText}>{item.status === 'completed' ? 'Mark invoiced' : `Move to ${statusLabels[statuses[statuses.indexOf(item.status) + 1]]}`}</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
      />
      <Modal visible={Boolean(editing)} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <View style={styles.overlay}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Job details</Text>
            <Text style={styles.label}>Assigned team member</Text>
            <TextInput value={draft.assigned_staff} onChangeText={(value) => setDraft((current) => ({ ...current, assigned_staff: value }))} placeholder="Enter a team member’s name" style={styles.input} />
            <Text style={styles.label}>Work notes</Text>
            <TextInput value={draft.notes} onChangeText={(value) => setDraft((current) => ({ ...current, notes: value }))} placeholder="Instructions, parts, or customer requests" multiline style={[styles.input, styles.multiline]} />
            <View style={styles.actions}>
              <Pressable onPress={() => setEditing(null)} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>Cancel</Text></Pressable>
              <Pressable disabled={busy} onPress={() => void saveDetails()} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryButtonText}>{busy ? 'Saving…' : 'Save details'}</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  appBar: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, backgroundColor: colors.card },
  appBarBack: { width: 40, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  appBarCopy: { flex: 1, minWidth: 0 },
  appBarTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  appBarSubtitle: { color: colors.muted, fontSize: 11, marginTop: 2 },
  appBarAction: { width: 42, height: 42, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 18, paddingBottom: 36, gap: 12 },
  stats: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  stat: { flex: 1, backgroundColor: colors.card, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: colors.border },
  statValue: { color: colors.text, fontSize: 20, fontWeight: '800' },
  statLabel: { color: colors.muted, fontSize: 10, marginTop: 4 },
  search: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, color: colors.text, paddingHorizontal: 13, minHeight: 44 },
  filters: { gap: 8, paddingVertical: 12 },
  filter: { borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8 },
  filterSelected: { backgroundColor: colors.primary },
  filterText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  filterTextSelected: { color: colors.onPrimary },
  card: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14, gap: 10 },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  flex: { flex: 1 },
  customer: { color: colors.text, fontSize: 16, fontWeight: '700' },
  service: { color: colors.text, fontSize: 13, marginTop: 3 },
  muted: { color: colors.muted, fontSize: 12, marginTop: 4 },
  status: { borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: colors.primarySoft },
  statusText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  assignee: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  notes: { color: colors.text, fontSize: 12, lineHeight: 18, backgroundColor: colors.background, borderRadius: 10, padding: 10 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  primaryButton: { backgroundColor: colors.primary, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 11, flex: 1, alignItems: 'center', justifyContent: 'center' },
  primaryButtonText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  secondaryButton: { borderColor: colors.border, borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  secondaryButtonText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
  empty: { alignItems: 'center', padding: 30, backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 20 },
  modal: { backgroundColor: colors.card, borderRadius: 18, padding: 18, gap: 10 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800', marginBottom: 6 },
  label: { color: colors.text, fontSize: 12, fontWeight: '700' },
  input: { color: colors.text, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 11, minHeight: 44 },
  multiline: { minHeight: 100, textAlignVertical: 'top' },
});
