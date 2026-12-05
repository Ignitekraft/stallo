import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { LoadingState } from './LoadingState';
import { useAuth } from './auth';
import { hasNativePermission } from './access';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { getNativeWorkspace } from './workspace';
import { friendlyErrorMessage } from './errorHandling';
import { shareCsv } from './shareCsv';

type Movement = {
  id: string;
  product_id: string;
  product_name: string | null;
  product_sku: string | null;
  type: 'IN' | 'OUT' | 'ADJUSTMENT' | string;
  quantity: number;
  reason: string | null;
  reference_id: string | null;
  branch_name: string | null;
  created_at: string;
  created_by: string | null;
};
type AccessState = 'checking' | 'allowed' | 'denied';
type MovementType = 'ALL' | 'IN' | 'OUT' | 'ADJUSTMENT';
type DateRange = 'ALL' | '7' | '30';

const PAGE_SIZE = 50;

function escapeFilterTerm(value: string) {
  return value.replace(/[\\",()%_]/g, '\\$&');
}

function movementLabel(type: string) {
  if (type === 'IN') return 'Stock in';
  if (type === 'OUT') return 'Stock out';
  if (type === 'ADJUSTMENT') return 'Adjustment';
  return type;
}

export default function AuditTrailScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessState>('checking');
  const [hasWorkspace, setHasWorkspace] = useState(true);
  const [rows, setRows] = useState<Movement[]>([]);
  const [total, setTotal] = useState(0);
  const [branchOptions, setBranchOptions] = useState<string[]>([]);
  const [actorNames, setActorNames] = useState<Record<string, string>>({});
  const [actorLookupUnavailable, setActorLookupUnavailable] = useState(false);
  const [query, setQuery] = useState('');
  const [movementType, setMovementType] = useState<MovementType>('ALL');
  const [dateRange, setDateRange] = useState<DateRange>('ALL');
  const [branch, setBranch] = useState('ALL');
  const [selected, setSelected] = useState<Movement | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const requestRef = useRef(0);

  useEffect(() => {
    let active = true;
    const checkAccess = async () => {
      if (!user?.id) {
        setHasWorkspace(false);
        setAccess('denied');
        return;
      }
      try {
        const workspace = await getNativeWorkspace(user.id);
        if (!active) return;
        setOrganizationId(workspace.organizationId);
        setHasWorkspace(Boolean(workspace.organizationId));
        if (!workspace.organizationId) {
          setAccess('denied');
          return;
        }
        const allowed = await hasNativePermission(user.id, workspace.organizationId, 'audit_trail', 'view');
        if (!active) return;
        setAccess(allowed ? 'allowed' : 'denied');
        if (!allowed) return;

        const [membersResult, branchesResult] = await Promise.all([
          supabase.from('organization_members').select('user_id,display_name,invited_email').eq('organization_id', workspace.organizationId),
          supabase.from('audit_trail_movements').select('branch_name').eq('organization_id', workspace.organizationId).order('created_at', { ascending: false }).limit(1000),
        ]);
        if (!active) return;
        if (membersResult.error) {
          console.warn('Could not resolve audit trail actor names:', membersResult.error);
          setActorLookupUnavailable(true);
        } else {
          setActorNames(Object.fromEntries((membersResult.data ?? []).map((member) => [
            member.user_id,
            member.display_name || member.invited_email || 'Team member',
          ])));
        }
        if (branchesResult.error) {
          console.warn('Could not load audit trail branch filters:', branchesResult.error);
        } else {
          setBranchOptions([...new Set((branchesResult.data ?? []).map((item) => item.branch_name).filter((name): name is string => Boolean(name)))].sort());
        }
      } catch (error) {
        console.error('Could not check audit trail access:', error);
        if (active) {
          setErrorMessage(friendlyErrorMessage(error, 'We couldn’t verify access to the audit trail.'));
          setAccess('denied');
        }
      }
    };
    void checkAccess();
    return () => { active = false; };
  }, [user?.id]);

  const loadRows = useCallback(async (append: boolean, preserveRows = false) => {
    if (!organizationId) return;
    const requestId = ++requestRef.current;
    const offset = append ? offsetRef.current : 0;
    if (append) setLoadingMore(true);
    else {
      if (!preserveRows) {
        setRows([]);
        setTotal(0);
      }
      setLoading(!preserveRows);
      setRefreshing(preserveRows);
      setErrorMessage(null);
    }

    try {
      const term = query.trim();

      const matchingActors = term
        ? Object.entries(actorNames).filter(([, name]) => name.toLowerCase().includes(term.toLowerCase())).map(([id]) => id)
        : [];
      let request = supabase.from('audit_trail_movements')
        .select('id,product_id,product_name,product_sku,type,quantity,reason,reference_id,branch_name,created_at,created_by', { count: 'exact' })
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });
      if (movementType !== 'ALL') request = request.eq('type', movementType);
      if (branch !== 'ALL') request = request.eq('branch_name', branch);
      if (dateRange !== 'ALL') {
        const days = Number(dateRange);
        request = request.gte('created_at', new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString());
      }
      if (term) {
        const escaped = escapeFilterTerm(term);
        const pattern = `"%${escaped}%"`;
        const filters = [
          `reason.ilike.${pattern}`,
          `reference_id.ilike.${pattern}`,
          `branch_name.ilike.${pattern}`,
          `product_name.ilike.${pattern}`,
          `product_sku.ilike.${pattern}`,
        ];
        if (matchingActors.length) filters.push(`created_by.in.(${matchingActors.join(',')})`);
        request = request.or(filters.join(','));
      }
      const { data, error, count } = await request.range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      if (requestId !== requestRef.current) return;
      const page = (data ?? []) as Movement[];
      offsetRef.current = offset + page.length;
      setRows((current) => append ? [...current, ...page] : page);
      setTotal(count ?? 0);
    } catch (error) {
      console.error('Could not load audit trail:', error);
      if (requestId === requestRef.current) {
        setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load the audit trail. Pull down to try again.'));
      }
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    }
  }, [actorNames, branch, dateRange, movementType, organizationId, query]);

  useEffect(() => {
    if (access !== 'allowed') return;
    void loadRows(false);
    return () => { requestRef.current += 1; };
  }, [access, loadRows]);

  const exportRows = async () => {
    try {
      await shareCsv('stallo-audit-trail.csv', [
        ['Date', 'Product', 'SKU', 'Movement', 'Quantity', 'Branch', 'Reason', 'Reference', 'Created by'],
        ...rows.map((row) => {
          return [
            new Date(row.created_at).toISOString(), row.product_name ?? 'Deleted product', row.product_sku,
            movementLabel(row.type), row.quantity, row.branch_name, row.reason, row.reference_id,
            row.created_by ? actorNames[row.created_by] ?? row.created_by : 'System',
          ];
        }),
      ], 'Export loaded audit activity');
    } catch (error) {
      console.error('Could not export audit trail:', error);
      Alert.alert('Could not export', friendlyErrorMessage(error, 'Audit activity could not be exported.'));
    }
  };

  const renderRow = ({ item }: { item: Movement }) => {
    const actor = item.created_by ? actorNames[item.created_by] ?? `Member · ${item.created_by.slice(0, 8)}` : 'System';
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${movementLabel(item.type)} for ${item.product_name ?? 'product'}`} onPress={() => setSelected(item)} style={styles.movementCard}>
        <View style={styles.movementHeading}>
          <View style={[styles.typePill, item.type === 'IN' ? styles.inPill : item.type === 'OUT' ? styles.outPill : styles.adjustmentPill]}>
            <Text style={[styles.typeText, item.type === 'IN' ? styles.inText : item.type === 'OUT' ? styles.outText : styles.adjustmentText]}>{movementLabel(item.type)}</Text>
          </View>
          <Text style={styles.dateText}>{new Date(item.created_at).toLocaleString()}</Text>
        </View>
        <View style={styles.movementInfo}>
          <View style={styles.movementCopy}>
            <Text style={styles.productName}>{item.product_name ?? 'Deleted product'}</Text>
            <Text style={styles.meta}>{item.product_sku || 'SKU unavailable'} · {item.branch_name || 'Branch not recorded'}</Text>
          </View>
          <Text style={styles.quantity}>{Number(item.quantity).toLocaleString()}</Text>
        </View>
        <Text numberOfLines={2} style={styles.reason}>{item.reason || 'No reason recorded'}</Text>
        <Text style={styles.actor}>By {actor}</Text>
      </Pressable>
    );
  };

  const selectedActor = selected?.created_by ? actorNames[selected.created_by] ?? `Member · ${selected.created_by.slice(0, 8)}` : 'System';

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Audit trail</Text>
          <Text style={styles.subtitle}>Inventory movements and adjustments</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Export loaded audit activity" disabled={!rows.length} onPress={() => void exportRows()} style={[styles.exportButton, !rows.length && styles.disabled]}>
          <Ionicons name="document-outline" size={17} color={colors.onPrimary} />
          <Text style={styles.exportText}>Export</Text>
        </Pressable>
      </View>
      {errorMessage ? <Text style={styles.errorBanner}>{errorMessage}</Text> : null}
      {access === 'denied' ? (
        <View style={styles.centerMessage}>
          <Text style={styles.emptyTitle}>{hasWorkspace ? 'Access not available' : 'No workspace found'}</Text>
          <Text style={styles.emptyText}>{errorMessage ?? (hasWorkspace
            ? 'You don’t have permission to view the audit trail for this workspace.'
            : 'Join a workspace to see inventory activity.')}</Text>
        </View>
      ) : (
        <>
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={17} color={colors.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Search product, SKU, reason, or reference" style={styles.search} />
          </View>
          <FlatList
            data={rows}
            keyExtractor={(row) => row.id}
            renderItem={renderRow}
            contentContainerStyle={styles.list}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void loadRows(false, true); }} tintColor={colors.primaryForeground} />}
            ListHeaderComponent={
              <View style={styles.filters}>
                <Text style={styles.sectionLabel}>Movement</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {([
                    ['ALL', 'All types'],
                    ['IN', 'Stock in'],
                    ['OUT', 'Stock out'],
                    ['ADJUSTMENT', 'Adjustments'],
                  ] as const).map(([value, label]) => (
                    <FilterChip key={value} label={label} selected={movementType === value} onPress={() => setMovementType(value)} />
                  ))}
                </ScrollView>
                <Text style={styles.sectionLabel}>Date range</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {([
                    ['ALL', 'Any time'],
                    ['7', 'Last 7 days'],
                    ['30', 'Last 30 days'],
                  ] as const).map(([value, label]) => (
                    <FilterChip key={value} label={label} selected={dateRange === value} onPress={() => setDateRange(value)} />
                  ))}
                </ScrollView>
                {branchOptions.length > 0 ? (
                  <>
                    <Text style={styles.sectionLabel}>Branch</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                      <FilterChip label="All branches" selected={branch === 'ALL'} onPress={() => setBranch('ALL')} />
                      {branchOptions.map((name) => <FilterChip key={name} label={name} selected={branch === name} onPress={() => setBranch(name)} />)}
                    </ScrollView>
                  </>
                ) : null}
                <View style={styles.resultsRow}>
                  <Text style={styles.resultsText}>{rows.length} of {total} movements</Text>
                  {actorLookupUnavailable ? <Text style={styles.lookupNote}>Actor names unavailable</Text> : null}
                </View>
              </View>
            }
            ListEmptyComponent={
              loading ? <LoadingState label="Loading audit trail" variant="list" itemType="workspace" count={5} /> :
                <Text style={styles.emptyText}>{errorMessage ? 'Audit activity could not be loaded.' : 'No inventory movements match these filters.'}</Text>
            }
            ListFooterComponent={rows.length < total ? (
              <View style={styles.footer}>
                <Text style={styles.exportNote}>CSV export includes only the activity currently loaded.</Text>
                <Pressable disabled={loadingMore} onPress={() => void loadRows(true)} style={[styles.loadMore, loadingMore && styles.disabled]}>
                  <Text style={styles.loadMoreText}>{loadingMore ? 'Loading…' : 'Load more activity'}</Text>
                </Pressable>
              </View>
            ) : null}
          />
        </>
      )}
      <Modal visible={Boolean(selected)} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <View style={styles.modalBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close movement details" style={StyleSheet.absoluteFill} onPress={() => setSelected(null)} />
          {selected ? (
            <View style={styles.modalCard}>
              <View style={styles.modalHeading}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>Movement details</Text>
                  <Text style={styles.modalSubtitle}>{new Date(selected.created_at).toLocaleString()}</Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setSelected(null)} style={[styles.closeButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}>
                  <Ionicons name="close" size={20} color={iconTileColors.foreground(colors.text)} />
                </Pressable>
              </View>
              <Detail label="Movement" value={movementLabel(selected.type)} />
              <Detail label="Product" value={selected.product_name ?? 'Deleted product'} />
              <Detail label="SKU" value={selected.product_sku ?? 'SKU unavailable'} />
              <Detail label="Quantity" value={String(selected.quantity)} />
              <Detail label="Branch" value={selected.branch_name ?? 'Not recorded'} />
              <Detail label="Reason" value={selected.reason ?? 'Not recorded'} />
              <Detail label="Reference" value={selected.reference_id ?? 'Not recorded'} />
              <Detail label="Recorded by" value={selectedActor} />
              <Detail label="Movement ID" value={selected.id} />
            </View>
          ) : null}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function FilterChip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={[styles.filterChip, selected && styles.filterChipSelected]}>
      <Text style={[styles.filterText, selected && styles.filterTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <View style={styles.detailRow}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 10, marginTop: 3 },
  exportButton: { height: 38, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.primary },
  exportText: { color: colors.onPrimary, fontSize: 12, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  errorBanner: { marginHorizontal: 14, marginTop: 10, padding: 11, borderRadius: 12, color: colors.text, backgroundColor: colors.dangerSoft, fontSize: 12 },
  searchWrap: { height: 46, marginHorizontal: 14, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 24, flexGrow: 1 },
  filters: { paddingTop: 12, paddingBottom: 8 },
  sectionLabel: { marginTop: 5, marginBottom: 7, color: colors.muted, fontSize: 10, fontWeight: '600', textTransform: 'uppercase' },
  chips: { flexDirection: 'row', gap: 7, paddingBottom: 5 },
  filterChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  filterChipSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primary },
  filterText: { color: colors.text, fontSize: 10, fontWeight: '600' },
  filterTextSelected: { color: colors.onPrimary },
  resultsRow: { minHeight: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  resultsText: { color: colors.muted, fontSize: 10 },
  lookupNote: { color: colors.warning, fontSize: 10 },
  movementCard: { marginBottom: 9, padding: 13, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  movementHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  typePill: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10 },
  inPill: { backgroundColor: colors.successSoft },
  outPill: { backgroundColor: colors.warningSoft },
  adjustmentPill: { backgroundColor: colors.infoSoft },
  typeText: { fontSize: 10, fontWeight: '700' },
  inText: { color: colors.success },
  outText: { color: colors.warning },
  adjustmentText: { color: colors.info },
  dateText: { color: colors.muted, fontSize: 9, flexShrink: 1, textAlign: 'right' },
  movementInfo: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  movementCopy: { flex: 1 },
  productName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  meta: { marginTop: 4, color: colors.muted, fontSize: 10 },
  quantity: { color: colors.text, fontSize: 16, fontWeight: '700' },
  reason: { marginTop: 9, color: colors.secondaryText, fontSize: 11, lineHeight: 16 },
  actor: { marginTop: 7, color: colors.muted, fontSize: 9 },
  emptyText: { paddingVertical: 24, color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  centerMessage: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 30 },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  loadMore: { alignSelf: 'center', marginTop: 9, marginBottom: 20, paddingHorizontal: 18, paddingVertical: 11, borderRadius: 13, backgroundColor: colors.primary },
  loadMoreText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  footer: { alignItems: 'center' },
  exportNote: { marginTop: 6, color: colors.muted, fontSize: 10, textAlign: 'center' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modalCard: { maxHeight: '85%', paddingHorizontal: 18, paddingTop: 18, paddingBottom: 28, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: colors.card },
  modalHeading: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 13, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  modalSubtitle: { marginTop: 4, color: colors.muted, fontSize: 10 },
  closeButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  detailRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  detailLabel: { width: 96, color: colors.muted, fontSize: 11 },
  detailValue: { flex: 1, color: colors.text, fontSize: 11, textAlign: 'right' },
});
