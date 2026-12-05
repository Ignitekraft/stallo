import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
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

type Branch = { branch_name: string };
type Product = { id: string; sku: string | null; name: string };
type StockTakeLine = Product & { systemCount: number; physicalCount: string };
type InventoryRow = { product_id: string; current_stock: number };
type AccessState = 'checking' | 'allowed' | 'denied';

const PAGE_SIZE = 1000;
const NO_BRANCH = '__NO_BRANCH__';

export function StockTakeScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessState>('checking');
  const [hasWorkspace, setHasWorkspace] = useState(true);
  const [canCreate, setCanCreate] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchName, setBranchName] = useState(NO_BRANCH);
  const [rows, setRows] = useState<StockTakeLine[]>([]);
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('Physical count');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const countDrafts = useRef<Record<string, Record<string, string>>>({});
  const loadRequest = useRef(0);
  const initializationRequest = useRef(0);

  const loadBranch = useCallback(async (orgId: string, selectedBranch: string) => {
    const requestId = ++loadRequest.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const products: Product[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('products')
          .select('id,sku,name')
          .eq('organization_id', orgId)
          .order('name')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as Product[];
        products.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const inventory: InventoryRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase.from('inventory')
          .select('product_id,current_stock')
          .eq('organization_id', orgId)
          .eq('branch_name', selectedBranch)
          .order('product_id')
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const page = (data ?? []) as InventoryRow[];
        inventory.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      if (requestId !== loadRequest.current) return false;
      const stockByProduct = new Map(inventory.map((item) => [item.product_id, Number(item.current_stock) || 0]));
      const drafts = countDrafts.current[selectedBranch] ?? {};
      setRows(products.map((product) => ({
        ...product,
        systemCount: stockByProduct.get(product.id) ?? 0,
        physicalCount: drafts[product.id] ?? '',
      })));
      return true;
    } catch (error) {
      console.error('Could not load stock-take data:', error);
      if (requestId === loadRequest.current) {
        setRows([]);
        setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load this branch’s inventory. Pull down to try again.'));
      }
      return false;
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const initialize = useCallback(async () => {
    const requestId = ++initializationRequest.current;
    loadRequest.current += 1;
    setLoading(true);
    setAccess('checking');
    setErrorMessage(null);
    setRows([]);
    setBranches([]);
    if (!user?.id) {
      setHasWorkspace(false);
      setAccess('denied');
      setLoading(false);
      return;
    }
    try {
      const workspace = await getNativeWorkspace(user.id);
      if (requestId !== initializationRequest.current) return;
      setOrganizationId(workspace.organizationId);
      setHasWorkspace(Boolean(workspace.organizationId));
      if (!workspace.organizationId) {
        setAccess('denied');
        return;
      }

      const canView = await hasNativePermission(user.id, workspace.organizationId, 'stock_take', 'view');
      if (requestId !== initializationRequest.current) return;
      if (!canView) {
        setAccess('denied');
        return;
      }
      const canApply = await hasNativePermission(user.id, workspace.organizationId, 'stock_take', 'create');
      if (requestId !== initializationRequest.current) return;

      const { data, error } = await supabase.rpc('get_inventory_branches', {
        _organization_id: workspace.organizationId,
      });
      if (error) throw error;
      if (requestId !== initializationRequest.current) return;
      const branchNames = ((data ?? []) as Branch[]).map((branch) => branch.branch_name);
      const initialBranch = branchNames.includes(workspace.branchName) ? workspace.branchName : branchNames[0] ?? NO_BRANCH;
      setBranches(branchNames);
      setBranchName(initialBranch);
      setCanCreate(canApply);
      setAccess('allowed');
      if (initialBranch !== NO_BRANCH) await loadBranch(workspace.organizationId, initialBranch);
      else setRows([]);
    } catch (error) {
      console.error('Could not initialize stock take:', error);
      if (requestId === initializationRequest.current) {
        setAccess('denied');
        setErrorMessage(friendlyErrorMessage(error, 'We couldn’t verify stock-take access. Please try again.'));
      }
    } finally {
      if (requestId === initializationRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [loadBranch, user?.id]);

  useEffect(() => {
    void initialize();
    return () => {
      initializationRequest.current += 1;
      loadRequest.current += 1;
    };
  }, [initialize]);

  const filteredRows = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? rows.filter((row) => `${row.name} ${row.sku ?? ''}`.toLowerCase().includes(term)) : rows;
  }, [query, rows]);

  const counted = rows.filter((row) => row.physicalCount !== '').length;
  const matched = rows.filter((row) => row.physicalCount !== '' && Number(row.physicalCount) === row.systemCount).length;
  const variances = rows.filter((row) => row.physicalCount !== '' && Number(row.physicalCount) !== row.systemCount);
  const progress = rows.length ? Math.round((counted / rows.length) * 100) : 0;
  const canCount = Boolean(organizationId) && branchName !== NO_BRANCH && canCreate;

  const updatePhysicalCount = (productId: string, value: string) => {
    if (value !== '' && (!/^\d+$/.test(value) || Number(value) > 2147483647)) return;
    const branchDrafts = { ...(countDrafts.current[branchName] ?? {}) };
    if (value === '') delete branchDrafts[productId];
    else branchDrafts[productId] = value;
    countDrafts.current[branchName] = branchDrafts;
    setRows((current) => current.map((row) => row.id === productId ? { ...row, physicalCount: value } : row));
  };

  const selectBranch = (nextBranch: string) => {
    if (busy || nextBranch === branchName || !organizationId) return;
    setBranchName(nextBranch);
    setRows([]);
    if (nextBranch === NO_BRANCH) return;
    void loadBranch(organizationId, nextBranch);
  };

  const exportRows = async () => {
    try {
      await shareCsv('stallo-stock-take.csv', [
        ['Branch', 'Product', 'SKU', 'System count', 'Physical count', 'Variance', 'Status', 'Reason'],
        ...filteredRows.map((row) => {
          const physical = row.physicalCount === '' ? null : Number(row.physicalCount);
          const variance = physical === null ? null : physical - row.systemCount;
          return [
            branchName,
            row.name,
            row.sku,
            row.systemCount,
            physical,
            variance,
            physical === null ? 'Not counted' : variance === 0 ? 'Match' : 'Variance',
            reason,
          ];
        }),
      ], 'Export stock-take sheet');
    } catch (error) {
      console.error('Could not export stock-take sheet:', error);
      Alert.alert('Could not export', friendlyErrorMessage(error, 'The stock-take sheet could not be exported.'));
    }
  };

  const applyVariances = async () => {
    if (!canCount || !organizationId || !variances.length) return;
    if (!reason.trim()) {
      Alert.alert('Add a reason', 'Enter why these stock differences are being applied.');
      return;
    }

    setBusy(true);
    const failures: { row: StockTakeLine; message: string }[] = [];
    let applied = 0;
    try {
      for (const row of variances) {
        const { data, error } = await supabase.rpc('perform_stock_take', {
          _product_id: row.id,
          _branch_name: branchName,
          _physical_count: Number(row.physicalCount),
          _reason: reason.trim(),
        });
        if (error) failures.push({ row, message: friendlyErrorMessage(error, 'Adjustment failed.') });
        else if (typeof data !== 'number') failures.push({ row, message: 'The server returned no adjustment result.' });
        else applied += 1;
      }

      countDrafts.current[branchName] = Object.fromEntries(
        failures.map(({ row }) => [row.id, row.physicalCount]),
      );
      const refreshed = await loadBranch(organizationId, branchName);
      if (!refreshed) {
        Alert.alert(
          applied ? 'Adjustments applied; refresh failed' : 'Could not refresh stock take',
          `${applied} adjustment${applied === 1 ? '' : 's'} applied and ${failures.length} failed. Failed counts are preserved; refresh the sheet before retrying.`,
        );
        return;
      }
      if (failures.length) {
        const details = failures.slice(0, 3).map(({ row, message }) => `${row.name}: ${message}`).join('\n');
        const more = failures.length > 3 ? `\nAnd ${failures.length - 3} more item(s).` : '';
        Alert.alert(
          applied ? 'Stock take partly applied' : 'No adjustments applied',
          `${applied} applied, ${failures.length} failed.${details ? `\n${details}` : ''}${more}\nFailed counts remain in the sheet.`,
        );
      } else {
        Alert.alert('Stock take complete', `${applied} stock adjustment${applied === 1 ? '' : 's'} applied.`);
      }
    } catch (error) {
      console.error('Could not apply stock-take adjustments:', error);
      Alert.alert('Stock take refresh failed', friendlyErrorMessage(error, 'The adjustments may have been applied, but the updated stock could not be loaded. Refresh before retrying.'));
    } finally {
      setBusy(false);
    }
  };

  const renderRow = ({ item }: { item: StockTakeLine }) => {
    const physical = item.physicalCount === '' ? null : Number(item.physicalCount);
    const variance = physical === null ? null : physical - item.systemCount;
    return (
      <View style={styles.productRow}>
        <View style={styles.productCopy}>
          <Text style={styles.productName}>{item.name}</Text>
          <Text style={styles.productMeta}>{item.sku || 'No SKU'} · System: {item.systemCount}</Text>
        </View>
        <View style={styles.countColumn}>
          {canCreate ? (
            <TextInput
              accessibilityLabel={`Physical count for ${item.name}`}
              editable={!busy}
              keyboardType="number-pad"
              maxLength={10}
              value={item.physicalCount}
              onChangeText={(value) => updatePhysicalCount(item.id, value)}
              placeholder="Count"
              style={styles.countInput}
            />
          ) : <Text style={styles.readOnly}>View only</Text>}
          {variance !== null && (
            <Text style={[styles.variance, variance === 0 ? styles.matched : variance > 0 ? styles.positive : styles.negative]}>
              {variance === 0 ? 'Match' : `${variance > 0 ? '+' : ''}${variance}`}
            </Text>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Stock take</Text>
          <Text style={styles.subtitle}>{branchName === NO_BRANCH ? 'Choose a branch' : branchName}</Text>
        </View>
        {rows.length > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Export stock-take sheet" onPress={() => void exportRows()} style={[styles.exportButton, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
            <Ionicons name="document-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} />
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh inventory" disabled={loading || busy} onPress={() => {
          if (!organizationId || branchName === NO_BRANCH) return;
          setRefreshing(true);
          void loadBranch(organizationId, branchName);
        }} style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primary) }]}>
          <Ionicons name="refresh" size={19} color={iconTileColors.foreground(colors.onPrimary)} />
        </Pressable>
      </View>

      {errorMessage ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{errorMessage}</Text>
          <Pressable onPress={() => {
            if (access === 'denied') void initialize();
            else if (organizationId && branchName !== NO_BRANCH) {
              setRefreshing(true);
              void loadBranch(organizationId, branchName);
            }
          }}><Text style={styles.retryText}>Try again</Text></Pressable>
        </View>
      ) : null}

      {access === 'denied' ? (
        <View style={styles.branchNotice}>
          <View style={[styles.noticeIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="shield-checkmark" size={22} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
          <Text style={styles.noticeTitle}>{errorMessage ? 'Could not verify access' : hasWorkspace ? 'Access not available' : 'No workspace found'}</Text>
          <Text style={styles.noticeText}>{errorMessage ?? (hasWorkspace ? 'You don’t have permission to view stock takes for this workspace.' : 'Join or create a workspace to reconcile physical stock.')}</Text>
        </View>
      ) : (
        <>
          {branches.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.branchScroll} contentContainerStyle={styles.branchChoices}>
              {branches.map((name) => (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityState={{ selected: branchName === name }}
                  disabled={busy}
                  onPress={() => selectBranch(name)}
                  style={[styles.branchChoice, branchName === name && styles.branchChoiceActive]}
                >
                  <Text style={[styles.branchChoiceText, branchName === name && styles.branchChoiceTextActive]}>{name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {branchName === NO_BRANCH ? (
            <View style={styles.branchNotice}>
              <View style={[styles.noticeIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="business-outline" size={22} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
              <Text style={styles.noticeTitle}>A branch is required</Text>
              <Text style={styles.noticeText}>Create a business branch before reconciling physical stock. Stock counts are applied to one branch at a time.</Text>
            </View>
          ) : (
            <>
              {!canCreate ? (
                <View style={styles.readOnlyNotice}>
                  <Text style={styles.readOnlyNoticeText}>You can review this count sheet, but don’t have permission to apply adjustments.</Text>
                </View>
              ) : null}
              <View style={styles.searchWrap}>
                <Ionicons name="search" size={17} color={colors.muted} />
                <TextInput value={query} onChangeText={setQuery} placeholder="Find product or SKU" style={styles.search} />
              </View>
              <FlatList
                data={filteredRows}
                keyExtractor={(row) => row.id}
                renderItem={renderRow}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.list}
                refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
                  if (!organizationId || branchName === NO_BRANCH) return;
                  setRefreshing(true);
                  void loadBranch(organizationId, branchName);
                }} tintColor={colors.primaryForeground} />}
                ListHeaderComponent={
                  <View style={styles.overview}>
                    <View style={styles.metrics}>
                      <Metric label="Products" value={String(rows.length)} />
                      <Metric label="Counted" value={`${counted}/${rows.length}`} />
                      <Metric label="Matched" value={String(matched)} />
                      <Metric label="Variances" value={String(variances.length)} emphasis />
                    </View>
                    <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progress}%` }]} /></View>
                    <Text style={styles.progressLabel}>{progress}% counted · leave a count blank to skip</Text>
                    {canCreate ? (
                      <>
                        <Text style={styles.reasonLabel}>Reason for differences</Text>
                        <TextInput value={reason} onChangeText={setReason} placeholder="e.g. Monthly physical count" style={styles.reasonInput} />
                        <Text style={styles.hint}>Applying a difference records an auditable stock adjustment.</Text>
                      </>
                    ) : null}
                    <Text style={styles.sheetTitle}>Count sheet</Text>
                  </View>
                }
                ListEmptyComponent={
                  loading ? <LoadingState label="Loading branch inventory" variant="list" itemType="product" count={5} /> :
                    <Text style={styles.empty}>{errorMessage ? 'Inventory could not be loaded.' : 'No products match this search.'}</Text>
                }
              />
              {canCreate ? (
                <View style={styles.footer}>
                  <Text style={styles.footerText}>{variances.length} variance{variances.length === 1 ? '' : 's'} to apply</Text>
                  <Pressable accessibilityRole="button" disabled={busy || loading || !variances.length} onPress={() => void applyVariances()} style={[styles.applyButton, (busy || loading || !variances.length) && styles.disabled]}>
                    <Ionicons name="checkmark" size={18} color={colors.onPrimary} />
                    <Text style={styles.applyText}>{busy ? 'Applying…' : `Apply ${variances.length} adjustment${variances.length === 1 ? '' : 's'}`}</Text>
                  </Pressable>
                </View>
              ) : null}
            </>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

function Metric({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <View style={[styles.metric, emphasis && styles.metricEmphasis]}>
      <Text numberOfLines={1} style={styles.metricLabel}>{label}</Text>
      <Text numberOfLines={1} style={styles.metricValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.card },
  back: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 12, marginTop: 3 },
  refresh: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  exportButton: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  branchScroll: { height: 54, flexGrow: 0, flexShrink: 0 },
  branchChoices: { paddingHorizontal: 14, paddingVertical: 9, gap: 7 },
  branchChoice: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  branchChoiceActive: { borderColor: colors.primaryBorder, backgroundColor: colors.primary },
  branchChoiceText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  branchChoiceTextActive: { color: colors.onPrimary },
  branchNotice: { flex: 1, padding: 28, alignItems: 'center', justifyContent: 'center' },
  noticeIcon: { width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  noticeTitle: { marginTop: 16, color: colors.text, fontSize: 18, fontWeight: '700' },
  noticeText: { maxWidth: 340, marginTop: 8, color: colors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  errorBanner: { marginHorizontal: 14, marginTop: 12, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.danger, backgroundColor: colors.dangerSoft },
  errorText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  retryText: { marginTop: 8, color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  readOnlyNotice: { marginHorizontal: 14, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: colors.infoSoft },
  readOnlyNoticeText: { color: colors.text, fontSize: 11, lineHeight: 16 },
  searchWrap: { height: 46, marginHorizontal: 14, marginTop: 8, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  search: { flex: 1, color: colors.text, fontSize: 14 },
  list: { paddingHorizontal: 14, paddingBottom: 16, flexGrow: 1 },
  overview: { paddingTop: 12, paddingBottom: 10 },
  metrics: { flexDirection: 'row', gap: 6 },
  metric: { flex: 1, minWidth: 0, minHeight: 64, padding: 8, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  metricEmphasis: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  metricLabel: { color: colors.muted, fontSize: 10 },
  metricValue: { marginTop: 6, color: colors.text, fontSize: 17, fontWeight: '700' },
  progressTrack: { height: 7, marginTop: 14, overflow: 'hidden', borderRadius: 4, backgroundColor: colors.backgroundSecondary },
  progressFill: { height: 7, borderRadius: 4, backgroundColor: colors.primary, borderWidth: 1, borderColor: colors.primaryBorder },
  progressLabel: { marginTop: 6, color: colors.muted, fontSize: 11 },
  reasonLabel: { marginTop: 16, color: colors.text, fontSize: 13, fontWeight: '600' },
  reasonInput: { height: 44, marginTop: 7, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 14 },
  hint: { marginTop: 5, color: colors.muted, fontSize: 11, lineHeight: 16 },
  sheetTitle: { marginTop: 18, marginBottom: 6, color: colors.text, fontSize: 16, fontWeight: '700' },
  productRow: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  productCopy: { flex: 1 },
  productName: { color: colors.text, fontSize: 14, fontWeight: '600' },
  productMeta: { marginTop: 4, color: colors.muted, fontSize: 11 },
  countColumn: { width: 82, alignItems: 'flex-end' },
  countInput: { width: 76, height: 38, paddingHorizontal: 8, borderRadius: 11, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 14, textAlign: 'center' },
  readOnly: { color: colors.muted, fontSize: 10 },
  variance: { marginTop: 3, fontSize: 10, fontWeight: '700' },
  matched: { color: colors.success },
  positive: { color: colors.primaryForeground },
  negative: { color: colors.danger },
  empty: { paddingVertical: 24, color: colors.muted, fontSize: 13, textAlign: 'center' },
  footer: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card },
  footerText: { marginBottom: 8, color: colors.muted, fontSize: 12 },
  applyButton: { height: 48, borderRadius: 14, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  applyText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
  disabled: { opacity: 0.45 },
});
