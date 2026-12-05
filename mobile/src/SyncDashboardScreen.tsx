import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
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

type SyncStatus = 'SUCCESS' | 'FAILED' | 'PENDING' | 'RETRYING';
type SyncLog = {
  id: string;
  source: string;
  operation: string;
  status: SyncStatus;
  error_message: string | null;
  attempt_count: number;
  reference_id: string | null;
  created_at: string;
};
type Filter = 'all' | SyncStatus;
const filters: Filter[] = ['all', 'SUCCESS', 'FAILED', 'PENDING', 'RETRYING'];

export default function SyncDashboardScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [logs, setLogs] = useState<SyncLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      if (!workspace.organizationId) {
        setLogs([]);
        setCanEdit(false);
        return;
      }
      const [viewPermission, editPermission] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'website_sync', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'website_sync', 'edit'),
      ]);
      setCanEdit(editPermission && (workspace.role === 'owner' || workspace.role === 'manager'));
      if (!viewPermission && !editPermission) {
        setLogs([]);
        return;
      }
      const { data, error } = await supabase.from('sync_logs')
        .select('id,source,operation,status,error_message,attempt_count,reference_id,created_at')
        .eq('organization_id', workspace.organizationId)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      setLogs((data ?? []) as SyncLog[]);
    } catch (error) {
      console.error('Could not load sync activity:', error);
      Alert.alert('Could not load sync activity', friendlyErrorMessage(error, 'We couldn’t load sync history. Pull down to retry.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const stats = useMemo(() => ({
    total: logs.length,
    success: logs.filter((log) => log.status === 'SUCCESS').length,
    failed: logs.filter((log) => log.status === 'FAILED').length,
    pending: logs.filter((log) => log.status === 'PENDING' || log.status === 'RETRYING').length,
  }), [logs]);
  const filteredLogs = useMemo(() => {
    const term = query.trim().toLowerCase();
    return logs.filter((log) => {
      const matchesTerm = !term || `${log.source} ${log.operation} ${log.reference_id ?? ''} ${log.error_message ?? ''}`.toLowerCase().includes(term);
      return matchesTerm && (filter === 'all' || log.status === filter);
    });
  }, [logs, query, filter]);

  const retry = async (log: SyncLog) => {
    if (!organizationId || !canEdit || log.status !== 'FAILED') return;
    setBusyId(log.id);
    try {
      const { error } = await supabase.from('sync_logs').update({
        status: 'RETRYING',
        attempt_count: log.attempt_count + 1,
        error_message: null,
      }).eq('organization_id', organizationId).eq('id', log.id).eq('status', 'FAILED');
      if (error) throw error;
      await load();
      Alert.alert('Retry queued', 'The sync attempt was marked for retry.');
    } catch (error) {
      console.error('Could not queue sync retry:', error);
      Alert.alert('Could not retry sync', friendlyErrorMessage(error, 'This sync attempt could not be queued for retry.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <FlatList
        data={filteredLogs}
        keyExtractor={(log) => log.id}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListHeaderComponent={
          <View>
            <AppBackButton accessibilityLabel="Back to More" onPress={() => router.back()} style={styles.back} iconSize={20} label="More" labelStyle={styles.backText} />
            <Text style={styles.title}>Sync activity</Text>
            <Text style={styles.subtitle}>Review website, CSV import, and webhook sync attempts.</Text>
            <View style={styles.stats}>
              <Stat label="Total" value={stats.total} />
              <Stat label="Success" value={stats.success} tone="success" />
              <Stat label="Failed" value={stats.failed} tone="danger" />
              <Stat label="Pending / retry" value={stats.pending} tone="info" />
            </View>
            <TextInput value={query} onChangeText={setQuery} placeholder="Search source, operation, or error" style={styles.search} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
              {filters.map((item) => <Pressable key={item} onPress={() => setFilter(item)} style={[styles.filter, filter === item && styles.filterSelected]}><Text style={[styles.filterText, filter === item && styles.filterTextSelected]}>{item === 'all' ? 'All activity' : item}</Text></Pressable>)}
            </ScrollView>
          </View>
        }
        ListEmptyComponent={<View style={styles.empty}><Text style={styles.emptyTitle}>{loading ? 'Loading sync activity…' : 'No sync activity'}</Text><Text style={styles.muted}>{loading ? 'Please wait.' : logs.length ? 'Try another search or status filter.' : 'CSV imports and website webhook attempts appear here.'}</Text></View>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.top}>
              <View style={styles.flex}>
                <Text style={styles.operation}>{item.operation}</Text>
                <Text style={styles.muted}>{item.source} · {new Date(item.created_at).toLocaleString()}</Text>
              </View>
              <View style={[styles.badge, item.status === 'SUCCESS' && styles.successBadge, item.status === 'FAILED' && styles.failedBadge]}>
                <Text style={styles.badgeText}>{item.status}</Text>
              </View>
            </View>
            <View style={styles.metaRow}><Text style={styles.muted}>Attempts</Text><Text style={styles.metaValue}>{item.attempt_count}</Text></View>
            {item.reference_id ? <View style={styles.metaRow}><Text style={styles.muted}>Reference</Text><Text style={styles.reference} numberOfLines={1}>{item.reference_id}</Text></View> : null}
            {item.error_message ? <Text style={styles.error}>{item.error_message}</Text> : null}
            {item.status === 'FAILED' && canEdit && <Pressable disabled={busyId === item.id} onPress={() => void retry(item)} style={[styles.retryButton, busyId === item.id && styles.disabled]}><Ionicons name="refresh" size={15} color={colors.primaryForeground} /><Text style={styles.retryText}>{busyId === item.id ? 'Queueing…' : 'Queue retry'}</Text></Pressable>}
          </View>
        )}
      />
    </SafeAreaView>
  );
}

function Stat({ label, value, tone = 'default' }: { label: string; value: number; tone?: 'default' | 'success' | 'danger' | 'info' }) {
  const tint = tone === 'success' ? colors.success : tone === 'danger' ? colors.danger : tone === 'info' ? colors.info : colors.text;
  return <View style={styles.stat}><Text style={[styles.statValue, { color: tint }]}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, paddingBottom: 36, gap: 10 },
  back: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, marginBottom: 16, borderRadius: 12, backgroundColor: colors.primarySoft, paddingHorizontal: 10, paddingVertical: 7 },
  backText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  title: { color: colors.text, fontSize: 25, fontWeight: '800' },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 4, marginBottom: 12 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  stat: { flex: 1, minWidth: '46%', minHeight: 68, justifyContent: 'center', padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  statValue: { fontSize: 20, fontWeight: '800' },
  statLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  search: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 12, color: colors.text, paddingHorizontal: 13, minHeight: 44 },
  filters: { gap: 8, paddingVertical: 11 },
  filter: { borderWidth: 1, borderColor: colors.border, borderRadius: 18, paddingHorizontal: 11, paddingVertical: 8 },
  filterSelected: { backgroundColor: colors.primary },
  filterText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  filterTextSelected: { color: colors.onPrimary },
  card: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 13, gap: 9 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  flex: { flex: 1 },
  operation: { color: colors.text, fontSize: 14, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 11, marginTop: 3 },
  badge: { borderRadius: 12, backgroundColor: colors.infoSoft, paddingHorizontal: 8, paddingVertical: 5 },
  successBadge: { backgroundColor: colors.successSoft },
  failedBadge: { backgroundColor: colors.dangerSoft },
  badgeText: { color: colors.text, fontSize: 10, fontWeight: '700' },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  metaValue: { color: colors.text, fontSize: 11, fontWeight: '600' },
  reference: { color: colors.text, fontSize: 11, flex: 1, textAlign: 'right' },
  error: { color: colors.danger, backgroundColor: colors.dangerSoft, borderRadius: 9, padding: 9, fontSize: 11, lineHeight: 16 },
  retryButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 38, borderRadius: 10, backgroundColor: colors.primarySoft },
  retryText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
  empty: { alignItems: 'center', padding: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
});
