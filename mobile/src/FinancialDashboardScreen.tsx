import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon, type AppIconName } from './AppIcon';
import { AppText as Text } from './Typography';
import { colors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';

type WalletTotal = {
  currency: string;
  pending_settlement: string;
  confirmed_merchant_proceeds: string;
  pending_payments: string;
  total_received: string;
  tapkobo_fees_due: string;
  tapkobo_fees_collected: string;
  refunds_and_reversals: string;
};
type ExceptionRow = {
  id: string;
  provider: string | null;
  exception_type: string;
  severity: string;
  summary: string;
  source_type: string | null;
  source_id: string | null;
  status: string;
  last_seen_at: string;
  occurrence_count: number;
  resolution_reason: string | null;
};
type Settlement = {
  id: string;
  branch_name: string;
  provider: string;
  provider_settlement_id: string;
  currency: string;
  gross_amount: string;
  provider_fees: string;
  platform_fees: string;
  net_amount: string;
  status: string;
  settled_at: string | null;
  reported_at: string;
};
type FinancialTransaction = {
  id: string;
  provider: string;
  provider_transaction_id: string;
  provider_reference: string | null;
  payment_method: string;
  amount: string;
  currency: string;
  created_at: string;
  order_reference: string | null;
  branch_name: string | null;
  settlement_status: string;
  settlement_reference: string | null;
  settled_net_amount: string | null;
  provider_fee: string | null;
  tapkobo_fee: string | null;
};
type Run = {
  id: string;
  status: string;
  started_at: string;
  completed_at: string | null;
  records_examined: number;
  exceptions_found: number;
  failure_message: string | null;
};
type DashboardData = {
  metrics: { open_exceptions: number; unmatched_transactions: number; settlement_source: string | null; settlement_as_of: string | null };
  wallet_by_currency: WalletTotal[];
  exceptions: ExceptionRow[];
  recent_transactions: FinancialTransaction[];
  recent_settlements: Settlement[];
  runs: Run[];
};
type Valuation = {
  calculated_at: string;
  valuation_method: string;
  valuation_disclaimer: string;
  total_units: number;
  low_stock_count: number;
  out_of_stock_count: number;
  missing_cost_count: number;
  missing_cost_units: number;
  totals: { currency: string; estimated_value: string | null; low_stock_value: string | null; out_of_stock_value: string; cost_backed_rows: number }[];
  items: {
    id: string;
    sku: string;
    name: string;
    category: string;
    branch_name: string;
    quantity: number;
    reorder_point: number;
    currency: string;
    unit_cost: string | null;
    estimated_value: string | null;
    cost_status: 'AVAILABLE' | 'MISSING';
  }[];
};
type Section = 'overview' | 'transactions' | 'exceptions' | 'inventory';

const dateLabel = (value: string | null) => value ? new Date(value).toLocaleString() : 'Not reported';
const money = (value: string | null, currency: string) => value === null ? 'Cost unavailable' : `${value} ${currency}`;

export default function FinancialDashboardScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [canView, setCanView] = useState(false);
  const [canApprove, setCanApprove] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [valuation, setValuation] = useState<Valuation | null>(null);
  const [section, setSection] = useState<Section>('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedException, setSelectedException] = useState<ExceptionRow | null>(null);
  const [resolutionReason, setResolutionReason] = useState('');
  const [inventorySearch, setInventorySearch] = useState('');
  const [inventoryLimit, setInventoryLimit] = useState(50);

  const load = useCallback(async (refresh = false) => {
    if (!user) {
      setLoading(false);
      return;
    }
    if (refresh) setRefreshing(true);
    else setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      if (!workspace.organizationId) {
        setCanView(false);
        setDashboard(null);
        setValuation(null);
        return;
      }
      const [viewPermission, approvePermission] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'financials', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'financials', 'approve'),
      ]);
      setCanView(viewPermission);
      setCanApprove(approvePermission);
      if (!viewPermission) {
        setDashboard(null);
        setValuation(null);
        setLoadError(null);
        return;
      }
      const [dashboardResult, valuationResult] = await Promise.all([
        supabase.functions.invoke<DashboardData>('financial-reconciliation', {
          body: { action: 'dashboard', organization_id: workspace.organizationId },
        }),
        supabase.functions.invoke<Valuation>('financial-reconciliation', {
          body: { action: 'inventory', organization_id: workspace.organizationId },
        }),
      ]);
      if (dashboardResult.error) throw dashboardResult.error;
      if (valuationResult.error) throw valuationResult.error;
      if (!dashboardResult.data || !valuationResult.data) throw new Error('The financial report returned incomplete data. Please try again.');
      setDashboard(dashboardResult.data);
      setValuation(valuationResult.data);
      setLoadError(null);
    } catch (error) {
      console.error('Could not load financial dashboard:', error);
      setLoadError(friendlyErrorMessage(error, 'We couldn’t load the financial dashboard. Check your connection and try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  const performAction = async () => {
    if (!organizationId || busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('financial-reconciliation', {
        body: { action: 'run', organization_id: organizationId },
      });
      if (error) throw error;
      Alert.alert('Reconciliation complete', `Reconciliation completed. ${data?.findings ?? 0} active issue(s) found.`);
      await load(true);
    } catch (error) {
      console.error('Could not run financial reconciliation:', error);
      Alert.alert('Could not complete this action', friendlyErrorMessage(error, 'Please check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const resolveException = async () => {
    if (!organizationId || !selectedException || busy) return;
    if (resolutionReason.trim().length < 10) {
      Alert.alert('Add a resolution note', 'Please explain the resolution in at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.functions.invoke('financial-reconciliation', {
        body: {
          action: 'resolve',
          organization_id: organizationId,
          exception_id: selectedException.id,
          reason: resolutionReason.trim(),
        },
      });
      if (error) throw error;
      setSelectedException(null);
      setResolutionReason('');
      await load(true);
      Alert.alert('Issue resolved', 'The resolution note has been recorded.');
    } catch (error) {
      console.error('Could not resolve financial exception:', error);
      Alert.alert('Could not resolve issue', friendlyErrorMessage(error, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = (valuation?.items ?? []).filter((item) => {
    const query = inventorySearch.trim().toLowerCase();
    return !query || [item.name, item.sku, item.category, item.branch_name].some((value) => value.toLowerCase().includes(query));
  });

  if (loading) {
    return <SafeAreaView style={styles.safe}><View style={styles.center}><ActivityIndicator color={colors.primary} /><Text style={styles.muted}>Loading financial dashboard…</Text></View></SafeAreaView>;
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={colors.primary} />}
      >
        <View style={styles.heading}>
          <Text style={styles.title}>Financial dashboard</Text>
          <Text style={styles.subtitle}>Reconciliation, settlement evidence, and inventory valuation.</Text>
        </View>

        {loadError ? (
          <View style={styles.noticeError}>
            <Text style={styles.noticeTitle}>Financial data unavailable</Text>
            <Text style={styles.noticeText}>{loadError}</Text>
            <ActionButton label="Try again" icon="refresh" onPress={() => void load()} />
          </View>
        ) : !canView ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Access required</Text>
            <Text style={styles.muted}>You don’t have permission to view financial reconciliation for this workspace.</Text>
          </View>
        ) : (
          <>
            <View style={styles.warning}>
              <AppIcon name="document-outline" size={20} color={colors.primary} />
              <Text style={styles.warningText}>These are internal records, not a bank balance or a forecast of funds available for withdrawal. Confirmed proceeds require provider-reported settlement evidence.</Text>
            </View>

            {canApprove && (
              <View style={styles.actionRow}>
                <ActionButton label="Run reconciliation" icon="trending-up" disabled={busy} onPress={() => void performAction()} />
              </View>
            )}
            {busy && <View style={styles.inlineBusy}><ActivityIndicator size="small" color={colors.primary} /><Text style={styles.muted}>Updating financial records…</Text></View>}

            <View style={styles.tabs}>
              {([
                ['overview', 'Overview'],
                ['transactions', 'Payments'],
                ['exceptions', 'Issues'],
                ['inventory', 'Inventory'],
              ] as [Section, string][]).map(([key, label]) => (
                <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: section === key }} onPress={() => setSection(key)} style={[styles.tab, section === key && styles.tabActive]}>
                  <Text style={[styles.tabText, section === key && styles.tabTextActive]}>{label}</Text>
                </Pressable>
              ))}
            </View>

            {section === 'overview' && (
              <View style={styles.section}>
                <View style={styles.metricGrid}>
                  <Metric label="Open reconciliation issues" value={String(dashboard?.metrics.open_exceptions ?? 0)} />
                  <Metric label="Unmatched provider transactions" value={String(dashboard?.metrics.unmatched_transactions ?? 0)} />
                </View>
                <Text style={styles.sectionTitle}>Settlement totals by currency</Text>
                {(dashboard?.wallet_by_currency ?? []).length === 0 ? <Empty text="No verified settlement activity is recorded yet." /> : dashboard?.wallet_by_currency.map((item) => (
                  <View key={item.currency} style={styles.card}>
                    <Text style={styles.cardTitle}>{item.currency}</Text>
                    <MetricRow label="Pending settlement" value={money(item.pending_settlement, item.currency)} />
                    <MetricRow label="Confirmed merchant proceeds" value={money(item.confirmed_merchant_proceeds, item.currency)} />
                    <MetricRow label="Pending payments" value={money(item.pending_payments, item.currency)} />
                    <MetricRow label="Total received" value={money(item.total_received, item.currency)} />
                    <MetricRow label="Stallo fees due" value={money(item.tapkobo_fees_due, item.currency)} />
                    <MetricRow label="Stallo fees collected" value={money(item.tapkobo_fees_collected, item.currency)} />
                    <MetricRow label="Refunds and reversals" value={money(item.refunds_and_reversals, item.currency)} />
                  </View>
                ))}
                <Text style={styles.smallPrint}>Pending settlement is not a forecast of bank proceeds. Totals remain grouped by currency. {dashboard?.metrics.settlement_source ? `Provider evidence as of ${dateLabel(dashboard.metrics.settlement_as_of)}.` : 'No provider settlement report has been recorded.'}</Text>

                <Text style={styles.sectionTitle}>Recent settlements</Text>
                {(dashboard?.recent_settlements ?? []).slice(0, 20).map((settlement) => (
                  <View key={settlement.id} style={styles.listCard}>
                    <View style={styles.listHead}>
                      <Text style={styles.cardTitle}>{settlement.provider} · {settlement.status}</Text>
                      <Text style={styles.amount}>{money(settlement.net_amount, settlement.currency)}</Text>
                    </View>
                    <Text style={styles.muted}>{settlement.branch_name} · {dateLabel(settlement.settled_at ?? settlement.reported_at)}</Text>
                    <Text style={styles.muted}>Ref {settlement.provider_settlement_id}</Text>
                    <Text style={styles.muted}>Gross {money(settlement.gross_amount, settlement.currency)} · fees {money(settlement.provider_fees, settlement.currency)} + {money(settlement.platform_fees, settlement.currency)}</Text>
                  </View>
                ))}
                {!dashboard?.recent_settlements.length && <Empty text="No provider settlement records have been imported." />}

                <Text style={styles.sectionTitle}>Latest reconciliation runs</Text>
                {(dashboard?.runs ?? []).slice(0, 10).map((run) => (
                  <View key={run.id} style={styles.listCard}>
                    <View style={styles.listHead}><Text style={styles.cardTitle}>{run.status}</Text><Text style={styles.muted}>{dateLabel(run.started_at)}</Text></View>
                    <Text style={styles.muted}>{run.records_examined} records examined · {run.exceptions_found} issue(s)</Text>
                    {run.failure_message && <Text style={styles.errorText}>{run.failure_message}</Text>}
                  </View>
                ))}
                {!dashboard?.runs.length && <Empty text="No reconciliation runs yet. Run one to check internal and provider records." />}
              </View>
            )}

            {section === 'transactions' && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Recent verified payments</Text>
                <Text style={styles.muted}>Latest verified records with their provider settlement status and reported fees.</Text>
                {(dashboard?.recent_transactions ?? []).slice(0, 100).map((transaction) => (
                  <View key={transaction.id} style={styles.listCard}>
                    <View style={styles.listHead}>
                      <Text style={styles.cardTitle}>{money(transaction.amount, transaction.currency)}</Text>
                      <Text style={[styles.status, transaction.settlement_status === 'SETTLED' && styles.statusGood]}>{transaction.settlement_status.replaceAll('_', ' ')}</Text>
                    </View>
                    <Text style={styles.muted}>{transaction.provider} · {transaction.payment_method} · {dateLabel(transaction.created_at)}</Text>
                    <Text style={styles.muted}>{transaction.branch_name ?? 'Branch unavailable'} · Order {transaction.order_reference ?? 'not linked'}</Text>
                    <Text style={styles.muted}>Reference {transaction.provider_reference ?? transaction.provider_transaction_id}</Text>
                    <Text style={styles.muted}>Net {transaction.settled_net_amount ? money(transaction.settled_net_amount, transaction.currency) : 'Not confirmed'} · Provider fee {transaction.provider_fee ? money(transaction.provider_fee, transaction.currency) : 'not reported'} · Stallo fee {transaction.tapkobo_fee ? money(transaction.tapkobo_fee, transaction.currency) : 'not recorded'}</Text>
                  </View>
                ))}
                {!dashboard?.recent_transactions.length && <Empty text="No verified payments have been recorded." />}
              </View>
            )}

            {section === 'exceptions' && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Reconciliation issue queue</Text>
                <Text style={styles.muted}>Resolutions are recorded with an actor and reason; posted financial records are not edited.</Text>
                {(dashboard?.exceptions ?? []).map((item) => (
                  <View key={item.id} style={styles.listCard}>
                    <View style={styles.listHead}>
                      <Text style={[styles.status, item.severity === 'HIGH' || item.severity === 'CRITICAL' ? styles.statusBad : styles.statusWarn]}>{item.severity}</Text>
                      <Text style={[styles.status, item.status === 'OPEN' ? styles.statusWarn : styles.statusGood]}>{item.status}</Text>
                    </View>
                    <Text style={styles.cardTitle}>{item.exception_type.replaceAll('_', ' ')}</Text>
                    <Text style={styles.bodyText}>{item.summary}</Text>
                    <Text style={styles.muted}>{item.provider ?? 'Stallo'} · {item.source_type ?? 'record'} · seen {item.occurrence_count} time(s)</Text>
                    <Text style={styles.muted}>Last seen {dateLabel(item.last_seen_at)}</Text>
                    {item.status === 'OPEN' && canApprove && (
                      <ActionButton label="Resolve issue" icon="checkmark-circle" onPress={() => { setSelectedException(item); setResolutionReason(''); }} />
                    )}
                    {item.status !== 'OPEN' && item.resolution_reason && <Text style={styles.smallPrint}>Resolution: {item.resolution_reason}</Text>}
                  </View>
                ))}
                {!dashboard?.exceptions.length && <Empty text="No reconciliation issues are recorded." />}
              </View>
            )}

            {section === 'inventory' && valuation && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Inventory valuation</Text>
                <Text style={styles.muted}>{valuation.valuation_method} · calculated {dateLabel(valuation.calculated_at)}</Text>
                <View style={styles.metricGrid}>
                  <Metric label="Units in stock" value={String(valuation.total_units)} />
                  <Metric label="Low stock items" value={String(valuation.low_stock_count)} />
                  <Metric label="Out of stock items" value={String(valuation.out_of_stock_count)} />
                  <Metric label="Items missing cost" value={String(valuation.missing_cost_count)} />
                </View>
                {valuation.totals.map((total) => (
                  <View key={total.currency} style={styles.card}>
                    <Text style={styles.cardTitle}>{total.currency} estimated stock value</Text>
                    <Text style={styles.largeAmount}>{money(total.estimated_value, total.currency)}</Text>
                    <MetricRow label="Cost-backed stock rows" value={String(total.cost_backed_rows)} />
                    <MetricRow label="Low-stock value" value={money(total.low_stock_value, total.currency)} />
                    <MetricRow label="Out-of-stock value" value={money(total.out_of_stock_value, total.currency)} />
                  </View>
                ))}
                <View style={styles.warning}>
                  <AppIcon name="document-outline" size={20} color={colors.primary} />
                  <Text style={styles.warningText}>{valuation.valuation_disclaimer} Historical valuation trend: unavailable.</Text>
                </View>
                <TextInput value={inventorySearch} onChangeText={(text) => { setInventorySearch(text); setInventoryLimit(50); }} placeholder="Search product, SKU, category, or branch" placeholderTextColor={colors.muted} style={styles.search} />
                <Text style={styles.sectionTitle}>Stock items ({filteredItems.length})</Text>
                {filteredItems.slice(0, inventoryLimit).map((item) => (
                  <View key={item.id} style={styles.listCard}>
                    <Text style={styles.cardTitle}>{item.name}</Text>
                    <Text style={styles.muted}>{item.sku} · {item.category} · {item.branch_name}</Text>
                    <Text style={styles.bodyText}>{item.quantity} units · reorder at {item.reorder_point}</Text>
                    <Text style={styles.muted}>Unit cost {money(item.unit_cost, item.currency)} · estimated value {money(item.estimated_value, item.currency)}</Text>
                  </View>
                ))}
                {filteredItems.length > inventoryLimit && <ActionButton label="Load more items" icon="chevron-down" onPress={() => setInventoryLimit((limit) => limit + 50)} secondary />}
                {!filteredItems.length && <Empty text="No inventory rows match this search." />}
              </View>
            )}
          </>
        )}
      </ScrollView>

      <Modal visible={selectedException !== null} transparent animationType="fade" onRequestClose={() => setSelectedException(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Resolve reconciliation issue</Text>
            <Text style={styles.muted}>{selectedException?.summary}</Text>
            <Text style={styles.fieldLabel}>Resolution reason (at least 10 characters)</Text>
            <TextInput
              value={resolutionReason}
              onChangeText={setResolutionReason}
              placeholder="Explain what was reviewed and resolved"
              placeholderTextColor={colors.muted}
              multiline
              maxLength={1000}
              style={[styles.search, styles.multiline]}
            />
            <View style={styles.actionRow}>
              <ActionButton label="Cancel" icon="close" secondary onPress={() => setSelectedException(null)} />
              <ActionButton label={busy ? 'Saving…' : 'Confirm resolution'} icon="checkmark" disabled={busy} onPress={() => void resolveException()} />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <View style={styles.metric}><Text style={styles.muted}>{label}</Text><Text style={styles.metricValue}>{value}</Text></View>;
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return <View style={styles.metricRow}><Text style={styles.muted}>{label}</Text><Text style={styles.metricRowValue}>{value}</Text></View>;
}

function Empty({ text }: { text: string }) {
  return <View style={styles.empty}><Text style={styles.muted}>{text}</Text></View>;
}

function ActionButton({ label, icon, onPress, disabled = false, secondary = false }: { label: string; icon: AppIconName; onPress: () => void; disabled?: boolean; secondary?: boolean }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[styles.button, secondary && styles.buttonSecondary, disabled && styles.buttonDisabled]}>
      <AppIcon name={icon} size={17} color={secondary ? colors.primaryForeground : colors.onPrimary} />
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, paddingBottom: 36, gap: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  heading: { gap: 4, marginBottom: 2 },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  section: { gap: 10 },
  sectionTitle: { color: colors.text, fontSize: 17, fontWeight: '700', marginTop: 6 },
  card: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 9 },
  listCard: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 6 },
  cardTitle: { color: colors.text, fontSize: 15, fontWeight: '700', flexShrink: 1 },
  bodyText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  muted: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  smallPrint: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  warning: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, backgroundColor: colors.primarySoft, borderRadius: 14, padding: 12 },
  warningText: { color: colors.text, fontSize: 12, lineHeight: 18, flex: 1 },
  noticeError: { backgroundColor: colors.dangerSoft, borderRadius: 16, padding: 14, gap: 8 },
  noticeTitle: { color: colors.danger, fontSize: 15, fontWeight: '700' },
  noticeText: { color: colors.text, fontSize: 13, lineHeight: 19 },
  errorText: { color: colors.danger, fontSize: 12 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 42, borderRadius: 12, paddingHorizontal: 12, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  buttonSecondary: { backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.primaryBorder },
  buttonDisabled: { opacity: 0.55 },
  buttonText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  buttonTextSecondary: { color: colors.primaryForeground },
  inlineBusy: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tabs: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: 14, padding: 4, borderWidth: 1, borderColor: colors.border },
  tab: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  tabActive: { backgroundColor: colors.primary },
  tabText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  tabTextActive: { color: colors.onPrimary },
  metricGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  metric: { backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 13, gap: 5, flexGrow: 1, flexBasis: '45%' },
  metricValue: { color: colors.text, fontSize: 21, fontWeight: '700' },
  metricRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 8 },
  metricRowValue: { color: colors.text, fontSize: 12, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  amount: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  largeAmount: { color: colors.primary, fontSize: 23, fontWeight: '700' },
  status: { color: colors.muted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase' },
  statusGood: { color: colors.success },
  statusWarn: { color: colors.warning },
  statusBad: { color: colors.danger },
  empty: { alignItems: 'center', padding: 22, backgroundColor: colors.card, borderRadius: 14, borderWidth: 1, borderColor: colors.border },
  search: { minHeight: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, color: colors.text, backgroundColor: colors.card, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.55)' },
  modal: { backgroundColor: colors.background, borderRadius: 20, padding: 18, gap: 12 },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  fieldLabel: { color: colors.text, fontSize: 12, fontWeight: '600' },
  multiline: { minHeight: 100, textAlignVertical: 'top' },
});
