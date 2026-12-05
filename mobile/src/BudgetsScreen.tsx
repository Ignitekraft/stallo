import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { friendlyErrorMessage } from './errorHandling';

type Envelope = {
  id: string;
  organization_id: string;
  parent_id: string | null;
  name: string;
  code: string;
  allocation_type: 'percentage' | 'fixed' | 'manual';
  allocation_value: number;
  budget_amount: number;
  spent_amount: number;
  color: string;
  is_active: boolean;
  is_default: boolean;
  sort_order: number;
  notes: string | null;
};

type Expense = { id: string; description: string; vendor: string | null; amount: number; expense_date: string };
type ExpenseAllocation = { expense_id: string; envelope_id: string; amount: number };
type Draft = {
  id: string | null;
  parent_id: string | null;
  name: string;
  code: string;
  allocation_type: Envelope['allocation_type'];
  allocation_value: string;
  budget_amount: string;
  color: string;
  is_active: boolean;
  notes: string;
};

const defaultTemplates = [
  { name: 'Inventory / Restocking', code: 'inventory_restocking', value: 35, color: '#d66c88' },
  { name: 'Operating Expenses', code: 'operating_expenses', value: 20, color: '#a78bfa' },
  { name: 'Staff & Salaries', code: 'staff_salaries', value: 15, color: '#f59e0b' },
  { name: 'Taxes & Levies', code: 'taxes_levies', value: 8, color: '#34d399' },
  { name: 'Supplier Obligations', code: 'supplier_obligations', value: 7, color: '#60a5fa' },
  { name: 'Marketing & Growth', code: 'marketing_growth', value: 6, color: '#f472b6' },
  { name: "Owner's Draw", code: 'owners_draw', value: 5, color: '#f97316' },
  { name: 'Emergency Reserve', code: 'emergency_reserve', value: 4, color: '#2dd4bf' },
];

const currentMonth = () => {
  const now = new Date();
  return {
    start: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`,
    end: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()).padStart(2, '0')}`,
  };
};

const allocationAmount = (envelope: Pick<Envelope, 'allocation_type' | 'allocation_value' | 'budget_amount'>, revenue: number, parentAmount?: number) =>
  envelope.allocation_type === 'percentage'
    ? ((parentAmount ?? revenue) * Number(envelope.allocation_value || 0)) / 100
    : Number(envelope.budget_amount) || Number(envelope.allocation_value) || 0;

const formatDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export default function BudgetsScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const firstPeriod = useMemo(currentMonth, []);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [periodStart, setPeriodStart] = useState(firstPeriod.start);
  const [periodEnd, setPeriodEnd] = useState(firstPeriod.end);
  const [appliedPeriodStart, setAppliedPeriodStart] = useState(firstPeriod.start);
  const [appliedPeriodEnd, setAppliedPeriodEnd] = useState(firstPeriod.end);
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expenseAllocations, setExpenseAllocations] = useState<ExpenseAllocation[]>([]);
  const [revenue, setRevenue] = useState(0);
  const [trackedSpend, setTrackedSpend] = useState(0);
  const [permissions, setPermissions] = useState({ create: false, edit: false, remove: false });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingExpenseId, setSavingExpenseId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [assigningExpense, setAssigningExpense] = useState<Expense | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Envelope | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    if (!formatDate(appliedPeriodStart) || !formatDate(appliedPeriodEnd) || appliedPeriodStart > appliedPeriodEnd) {
      Alert.alert('Invalid budget period', 'Choose valid dates and ensure the end date is not before the start date.');
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      const orgId = workspace.organizationId;
      setOrganizationId(orgId);
      setCurrency(workspace.currency || '₦');
      if (!orgId) {
        setEnvelopes([]);
        setExpenses([]);
        setExpenseAllocations([]);
        setRevenue(0);
        setTrackedSpend(0);
        return;
      }

      const [createAccess, editAccess, deleteAccess] = await Promise.all(
        (['create', 'edit', 'delete'] as const).map(async (action) => {
          const { data, error } = await supabase.rpc('has_org_permission', {
            _user_id: user.id,
            _organization_id: orgId,
            _area: 'budgets',
            _action: action,
          });
          if (error) throw error;
          return data === true;
        }),
      );
      setPermissions({ create: createAccess, edit: editAccess, remove: deleteAccess });

      const periodEndExclusive = new Date(`${appliedPeriodEnd}T00:00:00.000Z`);
      periodEndExclusive.setUTCDate(periodEndExclusive.getUTCDate() + 1);
      const [envelopeResult, periodResult, ordersResult, expenseResult] = await Promise.all([
        supabase.from('budget_envelopes').select('*').eq('organization_id', orgId).order('sort_order').order('created_at'),
        supabase.from('budget_periods').select('id').eq('organization_id', orgId).eq('period_start', appliedPeriodStart).eq('period_end', appliedPeriodEnd).maybeSingle(),
        supabase.from('orders').select('total_amount').eq('organization_id', orgId)
          .gte('created_at', `${appliedPeriodStart}T00:00:00.000Z`).lt('created_at', periodEndExclusive.toISOString())
          .in('status', ['PAID', 'DELIVERED', 'PROCESSING', 'SHIPPED']),
        supabase.from('accounting_expenses').select('id,description,vendor,amount,expense_date').eq('organization_id', orgId)
          .gte('expense_date', appliedPeriodStart).lte('expense_date', appliedPeriodEnd)
          .in('status', ['POSTED', 'PARTIALLY_PAID', 'PENDING']),
      ]);
      if (envelopeResult.error) throw envelopeResult.error;
      if (periodResult.error) throw periodResult.error;
      if (ordersResult.error) throw ordersResult.error;
      if (expenseResult.error) throw expenseResult.error;

      let nextPeriodId: string | null = periodResult.data?.id ?? null;
      if (!nextPeriodId && (createAccess || editAccess)) {
        const { data, error } = await supabase.from('budget_periods')
          .insert({ organization_id: orgId, period_start: appliedPeriodStart, period_end: appliedPeriodEnd })
          .select('id')
          .single();
        if (error) throw error;
        nextPeriodId = data.id;
      }

      const nextExpenses = (expenseResult.data ?? []) as Expense[];
      let nextAllocations: ExpenseAllocation[] = [];
      if (nextExpenses.length > 0) {
        const { data, error } = await supabase.from('budget_expense_allocations')
          .select('expense_id,envelope_id,amount')
          .eq('organization_id', orgId)
          .in('expense_id', nextExpenses.map((expense) => expense.id));
        if (error) throw error;
        nextAllocations = (data ?? []) as ExpenseAllocation[];
      }

      const nextEnvelopes = (envelopeResult.data ?? []) as Envelope[];
      const nextRevenue = (ordersResult.data ?? []).reduce((sum, order) => sum + (Number(order.total_amount) || 0), 0);
      const nextSpend = nextExpenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
      setEnvelopes(nextEnvelopes);
      setExpenses(nextExpenses);
      setExpenseAllocations(nextAllocations);
      setRevenue(nextRevenue);
      setTrackedSpend(nextSpend);

      if (nextPeriodId && (createAccess || editAccess)) {
        const { error } = await supabase.from('budget_periods').update({
          eligible_revenue: nextRevenue,
          tracked_expenses: nextSpend,
        }).eq('id', nextPeriodId).eq('organization_id', orgId);
        if (error) throw error;

        const rows = nextEnvelopes.filter((item) => item.is_active).map((envelope) => {
          const parent = envelope.parent_id ? nextEnvelopes.find((item) => item.id === envelope.parent_id) : undefined;
          return {
            organization_id: orgId,
            budget_period_id: nextPeriodId,
            envelope_id: envelope.id,
            source_type: 'REVENUE_RULE',
            amount: allocationAmount(envelope, nextRevenue, parent ? allocationAmount(parent, nextRevenue) : undefined),
            rule_snapshot: {
              allocation_type: envelope.allocation_type,
              allocation_value: envelope.allocation_value,
              budget_amount: envelope.budget_amount,
              captured_at: new Date().toISOString(),
            },
          };
        });
        const positiveRows = rows.filter((row) => row.amount > 0);
        if (positiveRows.length > 0) {
          const { error: allocationError } = await supabase.from('budget_allocations')
            .upsert(positiveRows, { onConflict: 'organization_id,budget_period_id,envelope_id,source_type' });
          if (allocationError) throw allocationError;
        }
        const zeroIds = rows.filter((row) => row.amount <= 0).map((row) => row.envelope_id);
        if (zeroIds.length > 0) {
          const { error: deleteError } = await supabase.from('budget_allocations').delete()
            .eq('organization_id', orgId).eq('budget_period_id', nextPeriodId).eq('source_type', 'REVENUE_RULE')
            .in('envelope_id', zeroIds);
          if (deleteError) throw deleteError;
        }
      }
    } catch (error) {
      console.error('Could not load native budget data:', error);
      Alert.alert('Could not load budgets', friendlyErrorMessage(error, 'We couldn’t load budget data. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id, appliedPeriodStart, appliedPeriodEnd]);

  useEffect(() => {
    void load();
  }, [load]);

  const childrenOf = (id: string) => envelopes.filter((envelope) => envelope.parent_id === id && envelope.is_active);
  const spentForEnvelope = (id: string) => {
    const family = new Set([id, ...childrenOf(id).map((item) => item.id)]);
    const actualAllocations = expenseAllocations.filter((item) => family.has(item.envelope_id));
    if (actualAllocations.length) return actualAllocations.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    return envelopes.filter((item) => family.has(item.id)).reduce((sum, item) => sum + Number(item.spent_amount || 0), 0);
  };
  const rootEnvelopes = envelopes.filter((item) => item.is_active && !item.parent_id);
  const planned = rootEnvelopes.reduce((sum, item) => sum + allocationAmount(item, revenue), 0);
  const money = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const updateDraft = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => current ? { ...current, [key]: value } : current);

  const saveEnvelope = async () => {
    if (!organizationId || !draft) return;
    if (!draft.name.trim()) {
      Alert.alert('Name required', 'Give this budget envelope a name.');
      return;
    }
    const value = Number(draft.allocation_value);
    const budgetAmount = Number(draft.budget_amount);
    if (!Number.isFinite(value) || value < 0 || !Number.isFinite(budgetAmount) || budgetAmount < 0) {
      Alert.alert('Invalid allocation', 'Allocation values must be valid non-negative amounts.');
      return;
    }
    const parent = draft.parent_id ? envelopes.find((item) => item.id === draft.parent_id) : null;
    const type = parent ? (parent.allocation_type === 'percentage' ? 'percentage' : 'fixed') : draft.allocation_type;
    if (type === 'percentage' && value > 100) {
      Alert.alert('Allocation too high', 'A percentage allocation cannot exceed 100%.');
      return;
    }
    const siblings = envelopes.filter((item) => item.is_active && item.parent_id === draft.parent_id && item.id !== draft.id);
    if (parent) {
      const siblingTotal = siblings.reduce((sum, item) => sum + (parent.allocation_type === 'percentage' ? Number(item.allocation_value) : Number(item.budget_amount)), 0);
      const childValue = type === 'percentage' ? value : budgetAmount;
      const limit = parent.allocation_type === 'percentage' ? 100 : allocationAmount(parent, revenue);
      if (siblingTotal + childValue > limit + 0.000001) {
        Alert.alert('Exceeds parent allocation', `Sub-envelopes cannot exceed ${parent.allocation_type === 'percentage' ? '100% of their parent' : money(limit)}.`);
        return;
      }
    } else if (draft.id) {
      const children = childrenOf(draft.id);
      const childTotal = children.reduce((sum, item) => sum + (item.allocation_type === 'percentage' ? Number(item.allocation_value) : Number(item.budget_amount)), 0);
      const nextLimit = type === 'percentage' ? 100 : budgetAmount;
      if (children.length && children[0].allocation_type === 'percentage' !== (type === 'percentage')) {
        Alert.alert('Change sub-envelopes first', 'Change or remove sub-envelopes before switching the parent allocation mode.');
        return;
      }
      if (childTotal > nextLimit + 0.000001) {
        Alert.alert('Parent allocation too small', 'This envelope cannot be reduced below its active sub-envelope allocations.');
        return;
      }
    }

    const code = (draft.code || draft.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const payload = {
      organization_id: organizationId,
      parent_id: draft.parent_id,
      name: draft.name.trim(),
      code: code || `envelope_${Date.now()}`,
      allocation_type: type,
      allocation_value: type === 'percentage' ? value : 0,
      budget_amount: type === 'percentage' ? 0 : budgetAmount,
      color: draft.color.trim() || '#d66c88',
      is_active: draft.is_active,
      notes: draft.notes.trim() || null,
      is_default: false,
      sort_order: draft.id ? envelopes.find((item) => item.id === draft.id)?.sort_order ?? envelopes.length : envelopes.length,
    };
    setSaving(true);
    try {
      const query = draft.id
        ? supabase.from('budget_envelopes').update(payload).eq('organization_id', organizationId).eq('id', draft.id)
        : supabase.from('budget_envelopes').insert(payload);
      const { error } = await query;
      if (error) throw error;
      setDraft(null);
      await load();
    } catch (error) {
      console.error('Could not save budget envelope:', error);
      Alert.alert('Could not save envelope', friendlyErrorMessage(error, 'The budget envelope could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const seedDefaults = async () => {
    if (!organizationId || !permissions.create) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('budget_envelopes').insert(defaultTemplates.map((template, index) => ({
        organization_id: organizationId,
        name: template.name,
        code: template.code,
        allocation_type: 'percentage',
        allocation_value: template.value,
        budget_amount: 0,
        spent_amount: 0,
        color: template.color,
        is_active: true,
        is_default: true,
        sort_order: index,
        notes: 'Suggested envelope. Adjust to match your business.',
      })));
      if (error) throw error;
      await load();
    } catch (error) {
      console.error('Could not add suggested budget envelopes:', error);
      Alert.alert('Could not add envelopes', friendlyErrorMessage(error, 'Suggested envelopes could not be added.'));
    } finally {
      setSaving(false);
    }
  };

  const deleteEnvelope = async () => {
    if (!organizationId || !deleteTarget || !permissions.remove) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('budget_envelopes').delete()
        .eq('organization_id', organizationId).eq('id', deleteTarget.id);
      if (error) throw error;
      setDeleteTarget(null);
      await load();
    } catch (error) {
      console.error('Could not delete budget envelope:', error);
      Alert.alert('Could not delete envelope', friendlyErrorMessage(error, 'The envelope could not be deleted.'));
    } finally {
      setSaving(false);
    }
  };

  const assignExpense = async (expense: Expense, envelopeId: string | null) => {
    if (!organizationId || !permissions.edit) return;
    setSavingExpenseId(expense.id);
    try {
      const prior = expenseAllocations.find((item) => item.expense_id === expense.id);
      const { error: removeError } = await supabase.from('budget_expense_allocations').delete()
        .eq('organization_id', organizationId).eq('expense_id', expense.id);
      if (removeError) throw removeError;
      if (envelopeId) {
        const { error: insertError } = await supabase.from('budget_expense_allocations').insert({
          organization_id: organizationId,
          expense_id: expense.id,
          envelope_id: envelopeId,
          amount: Number(expense.amount),
        });
        if (insertError) {
          if (prior) {
            const { error: restoreError } = await supabase.from('budget_expense_allocations').insert({
              organization_id: organizationId,
              expense_id: expense.id,
              envelope_id: prior.envelope_id,
              amount: prior.amount,
            });
            if (restoreError) console.error('Could not restore the previous budget expense assignment:', restoreError);
          }
          throw insertError;
        }
      }
      setAssigningExpense(null);
      await load();
    } catch (error) {
      console.error('Could not assign expense to budget envelope:', error);
      Alert.alert('Could not assign expense', friendlyErrorMessage(error, 'The expense could not be assigned to that envelope.'));
    } finally {
      setSavingExpenseId(null);
    }
  };

  const openNew = (parent: Envelope | null = null) => setDraft({
    id: null,
    parent_id: parent?.id ?? null,
    name: '',
    code: '',
    allocation_type: parent ? parent.allocation_type === 'percentage' ? 'percentage' : 'fixed' : 'percentage',
    allocation_value: '10',
    budget_amount: '0',
    color: '#d66c88',
    is_active: true,
    notes: '',
  });
  const openEdit = (envelope: Envelope) => setDraft({
    id: envelope.id,
    parent_id: envelope.parent_id,
    name: envelope.name,
    code: envelope.code,
    allocation_type: envelope.allocation_type,
    allocation_value: String(envelope.allocation_value),
    budget_amount: String(envelope.budget_amount),
    color: envelope.color,
    is_active: envelope.is_active,
    notes: envelope.notes ?? '',
  });

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <Text style={styles.title}>Budgets</Text>
        <Pressable onPress={() => void load()} style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="refresh" size={19} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
      >
        <View style={styles.hero}>
          <Text style={styles.heroTitle}>Budgeting & cash flow</Text>
          <Text style={styles.heroText}>Plan operating allocations, review actual expenses, and see what remains available for the selected period.</Text>
        </View>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Review period</Text>
          <View style={styles.dateRow}>
            <View style={{ flex: 1 }}><Text style={styles.label}>From</Text><TextInput value={periodStart} onChangeText={setPeriodStart} placeholder="YYYY-MM-DD" style={styles.input} /></View>
            <View style={{ flex: 1 }}><Text style={styles.label}>To</Text><TextInput value={periodEnd} onChangeText={setPeriodEnd} placeholder="YYYY-MM-DD" style={styles.input} /></View>
          </View>
          <Pressable
            disabled={loading}
            onPress={() => {
              if (!formatDate(periodStart) || !formatDate(periodEnd) || periodStart > periodEnd) {
                Alert.alert('Invalid budget period', 'Choose valid dates and ensure the end date is not before the start date.');
                return;
              }
              setAppliedPeriodStart(periodStart);
              setAppliedPeriodEnd(periodEnd);
            }}
            style={[styles.smallButton, loading && styles.disabled]}
          ><Text style={styles.smallButtonText}>Apply period</Text></Pressable>
        </View>

        {loading ? <Text style={styles.muted}>Loading revenue, expenses, and allocations…</Text> : (
          <>
            <View style={styles.summaryGrid}>
              <Summary title="Eligible revenue" value={money(revenue)} />
              <Summary title="Planned allocation" value={money(planned)} />
              <Summary title="Recorded expenses" value={money(trackedSpend)} />
              <Summary title="Available after plan" value={money(Math.max(revenue - trackedSpend - planned, 0))} />
            </View>

            <View style={styles.sectionHeader}>
              <View style={{ flex: 1 }}><Text style={styles.sectionTitle}>Revenue envelopes</Text><Text style={styles.muted}>Sub-envelopes count toward their parent, not as additional planned funds.</Text></View>
              <Pressable disabled={!permissions.create} onPress={() => openNew()} style={[styles.addButton, !permissions.create && styles.disabled]}><Ionicons name="add" size={19} color={colors.onPrimary} /><Text style={styles.addButtonText}>Add</Text></Pressable>
            </View>
            {envelopes.length === 0 ? (
              <View style={styles.card}>
                <Text style={styles.muted}>No envelopes yet. Add your own or start with the suggested business categories.</Text>
                <Pressable disabled={!permissions.create || saving} onPress={() => void seedDefaults()} style={[styles.smallButton, (!permissions.create || saving) && styles.disabled]}><Text style={styles.smallButtonText}>Add suggested envelopes</Text></Pressable>
              </View>
            ) : rootEnvelopes.length === 0 ? (
              <View style={styles.card}><Text style={styles.muted}>There are no active top-level envelopes in this period.</Text></View>
            ) : rootEnvelopes.map((envelope) => {
              const amount = allocationAmount(envelope, revenue);
              const spent = spentForEnvelope(envelope.id);
              const children = childrenOf(envelope.id);
              return (
                <View key={envelope.id} style={styles.card}>
                  <View style={styles.envelopeTop}>
                    <View style={[styles.colorMark, { backgroundColor: envelope.color }]} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.envelopeName}>{envelope.name}</Text>
                      <Text style={styles.muted}>{envelope.allocation_type === 'percentage' ? `${envelope.allocation_value}% of revenue` : `${envelope.allocation_type} · ${money(amount)}`}</Text>
                    </View>
                    <View style={styles.envelopeActions}>
                      {permissions.edit && <Pressable onPress={() => openEdit(envelope)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="create-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                      {permissions.remove && <Pressable onPress={() => setDeleteTarget(envelope)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="trash-outline" size={18} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
                    </View>
                  </View>
                  <View style={styles.amountRow}><Text style={styles.amount}>{money(amount)}</Text><Text style={styles.muted}>{money(spent)} spent</Text></View>
                  <View style={styles.progressTrack}><View style={[styles.progress, { width: `${amount > 0 ? Math.min((spent / amount) * 100, 100) : 0}%`, backgroundColor: envelope.color }]} /></View>
                  {children.map((child) => {
                    const childAmount = allocationAmount(child, revenue, amount);
                    return (
                      <View key={child.id} style={styles.childRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.childName}>{child.name}</Text>
                          <Text style={styles.muted}>{child.allocation_type === 'percentage' ? `${child.allocation_value}% of parent · ${money(childAmount)}` : money(childAmount)}</Text>
                        </View>
                        <Text style={styles.muted}>{money(spentForEnvelope(child.id))} spent</Text>
                        {permissions.edit && <Pressable onPress={() => openEdit(child)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="create-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                        {permissions.remove && <Pressable onPress={() => setDeleteTarget(child)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="trash-outline" size={17} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
                      </View>
                    );
                  })}
                  {permissions.create && <Pressable onPress={() => openNew(envelope)} style={styles.textButton}><Text style={styles.textButtonText}>+ Add sub-envelope</Text></Pressable>}
                </View>
              );
            })}

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Assign expenses to envelopes</Text>
              <Text style={styles.muted}>Assignments affect budget reporting only. Accounting remains the source of truth.</Text>
              {expenses.length === 0 ? <Text style={styles.emptyText}>No recorded expenses were found in this period.</Text> : expenses.map((expense) => {
                const assignment = expenseAllocations.find((item) => item.expense_id === expense.id);
                const assignedEnvelope = envelopes.find((item) => item.id === assignment?.envelope_id);
                return (
                  <View key={expense.id} style={styles.expenseRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.envelopeName}>{expense.description}</Text>
                      <Text style={styles.muted}>{expense.vendor ? `${expense.vendor} · ` : ''}{expense.expense_date} · {money(Number(expense.amount))}</Text>
                    </View>
                    <Pressable disabled={!permissions.edit || savingExpenseId === expense.id} onPress={() => setAssigningExpense(expense)} style={styles.assignButton}>
                      <Text style={styles.assignButtonText}>{assignedEnvelope?.name ?? 'Assign'}</Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Cash-flow guardrail</Text>
              <Text style={styles.muted}>{revenue - trackedSpend - planned < 0 ? `Planned allocations exceed remaining cash by ${money(Math.abs(revenue - trackedSpend - planned))}. Review spending before approving discretionary draws.` : `The planned allocations leave ${money(Math.max(revenue - trackedSpend - planned, 0))} after recorded spend for the selected period.`}</Text>
              <Text style={styles.footnote}>Budgets are a planning layer. They do not create bank transfers or alter accounting records.</Text>
            </View>
          </>
        )}
      </ScrollView>

      <Modal visible={Boolean(draft)} transparent animationType="slide" onRequestClose={() => setDraft(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}><Text style={styles.modalTitle}>{draft?.id ? 'Edit envelope' : draft?.parent_id ? 'Add sub-envelope' : 'Add envelope'}</Text><Text style={styles.muted}>A sub-envelope is included in its parent allocation.</Text></View>
              <Pressable onPress={() => setDraft(null)}><Ionicons name="close" size={22} color={colors.text} /></Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.label}>Name</Text><TextInput value={draft?.name ?? ''} onChangeText={(value) => updateDraft('name', value)} placeholder="Envelope name" style={styles.input} />
              <Text style={styles.label}>Short code</Text><TextInput value={draft?.code ?? ''} onChangeText={(value) => updateDraft('code', value)} placeholder="short_code" autoCapitalize="none" style={styles.input} />
              {!draft?.parent_id && <><Text style={styles.label}>Allocation mode</Text><View style={styles.choiceRow}>{(['percentage', 'fixed', 'manual'] as const).map((type) => <Pressable key={type} onPress={() => updateDraft('allocation_type', type)} style={[styles.choice, draft?.allocation_type === type && styles.choiceActive]}><Text style={[styles.choiceText, draft?.allocation_type === type && styles.choiceTextActive]}>{type}</Text></Pressable>)}</View></>}
              <Text style={styles.label}>{draft?.allocation_type === 'percentage' ? 'Allocation (%)' : 'Amount'}</Text>
              <TextInput value={draft?.allocation_type === 'percentage' ? draft?.allocation_value ?? '' : draft?.budget_amount ?? ''} onChangeText={(value) => draft?.allocation_type === 'percentage' ? updateDraft('allocation_value', value) : updateDraft('budget_amount', value)} keyboardType="decimal-pad" style={styles.input} />
              <Text style={styles.label}>Color (hex)</Text><TextInput value={draft?.color ?? ''} onChangeText={(value) => updateDraft('color', value)} placeholder="#d66c88" autoCapitalize="none" style={styles.input} />
              <Text style={styles.label}>Notes</Text><TextInput value={draft?.notes ?? ''} onChangeText={(value) => updateDraft('notes', value)} multiline style={[styles.input, styles.multiline]} />
              {draft?.id && <Pressable onPress={() => updateDraft('is_active', !draft.is_active)} style={styles.toggleRow}><Text style={styles.envelopeName}>Active</Text><Text style={styles.assignButtonText}>{draft.is_active ? 'Yes' : 'No'}</Text></Pressable>}
            </ScrollView>
            <Pressable disabled={saving} onPress={() => void saveEnvelope()} style={[styles.saveButton, saving && styles.disabled]}><Text style={styles.saveButtonText}>{saving ? 'Saving…' : draft?.id ? 'Save envelope' : 'Add envelope'}</Text></Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={Boolean(assigningExpense)} transparent animationType="slide" onRequestClose={() => setAssigningExpense(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}><Text style={styles.modalTitle}>Assign expense</Text><Pressable onPress={() => setAssigningExpense(null)}><Ionicons name="close" size={22} color={colors.text} /></Pressable></View>
            <Text style={styles.muted}>{assigningExpense?.description}</Text>
            <ScrollView>
              <Pressable disabled={!permissions.edit} onPress={() => assigningExpense && void assignExpense(assigningExpense, null)} style={styles.optionRow}><Text style={styles.envelopeName}>Unassigned</Text><Ionicons name="remove" size={19} color={colors.muted} /></Pressable>
              {envelopes.filter((item) => item.is_active).map((item) => <Pressable key={item.id} disabled={!permissions.edit} onPress={() => assigningExpense && void assignExpense(assigningExpense, item.id)} style={styles.optionRow}><View style={[styles.colorMark, { backgroundColor: item.color }]} /><Text style={styles.envelopeName}>{item.name}</Text><Ionicons name="chevron-forward" size={17} color={colors.muted} /></Pressable>)}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={Boolean(deleteTarget)} transparent animationType="fade" onRequestClose={() => setDeleteTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.confirmCard}>
            <Text style={styles.modalTitle}>Delete {deleteTarget?.name}?</Text>
            <Text style={styles.muted}>This also removes its sub-envelopes and budget allocations. Accounting expenses remain unchanged.</Text>
            <View style={styles.actionRow}><Pressable onPress={() => setDeleteTarget(null)} style={styles.smallButton}><Text style={styles.smallButtonText}>Cancel</Text></Pressable><Pressable disabled={saving} onPress={() => void deleteEnvelope()} style={[styles.deleteButton, saving && styles.disabled]}><Text style={styles.deleteButtonText}>{saving ? 'Deleting…' : 'Delete'}</Text></Pressable></View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Summary({ title, value }: { title: string; value: string }) {
  return <View style={styles.summaryCard}><Text style={styles.summaryTitle}>{title}</Text><Text style={styles.summaryValue}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { height: 58, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center' },
  back: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginRight: 8, backgroundColor: colors.primarySoft },
  title: { flex: 1, fontSize: 21, fontWeight: '700', color: colors.text },
  refresh: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 15, gap: 12, paddingBottom: 40 },
  hero: { padding: 17, borderRadius: 18, backgroundColor: colors.brandSurface },
  heroTitle: { fontSize: 18, fontWeight: '700', color: colors.brandText },
  heroText: { fontSize: 12, lineHeight: 18, color: colors.secondaryText, marginTop: 5 },
  card: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  muted: { fontSize: 11, lineHeight: 16, color: colors.muted },
  dateRow: { flexDirection: 'row', gap: 9 },
  label: { color: colors.text, fontSize: 12, fontWeight: '600', marginTop: 7, marginBottom: 4 },
  input: { minHeight: 46, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.backgroundSecondary, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, fontSize: 14 },
  multiline: { minHeight: 78, textAlignVertical: 'top' },
  smallButton: { minHeight: 38, alignSelf: 'flex-start', justifyContent: 'center', alignItems: 'center', borderRadius: 11, backgroundColor: colors.primarySoft, paddingHorizontal: 12, marginTop: 5 },
  smallButtonText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  summaryCard: { width: '48%', minHeight: 78, flexGrow: 1, justifyContent: 'center', backgroundColor: colors.card, borderRadius: 15, borderWidth: 1, borderColor: colors.border, padding: 12 },
  summaryTitle: { fontSize: 10, color: colors.muted },
  summaryValue: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 6 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  addButton: { minHeight: 38, flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 11, backgroundColor: colors.primary, paddingHorizontal: 10 },
  addButtonText: { fontSize: 12, fontWeight: '700', color: colors.onPrimary },
  envelopeTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  colorMark: { width: 10, height: 30, borderRadius: 5 },
  envelopeName: { fontSize: 13, color: colors.text, fontWeight: '600' },
  envelopeActions: { flexDirection: 'row', gap: 4 },
  iconButton: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.backgroundSecondary },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  amount: { fontSize: 17, fontWeight: '700', color: colors.text },
  progressTrack: { height: 6, borderRadius: 4, backgroundColor: colors.backgroundSecondary, overflow: 'hidden' },
  progress: { height: 6, borderRadius: 4 },
  childRow: { minHeight: 51, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 7 },
  childName: { fontSize: 12, color: colors.text, fontWeight: '600' },
  textButton: { alignSelf: 'flex-start', paddingVertical: 6 },
  textButtonText: { fontSize: 12, color: colors.primaryForeground, fontWeight: '600' },
  expenseRow: { minHeight: 58, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 6 },
  assignButton: { maxWidth: 120, minHeight: 36, borderRadius: 10, backgroundColor: colors.primarySoft, justifyContent: 'center', paddingHorizontal: 9 },
  assignButtonText: { fontSize: 11, color: colors.primaryForeground, fontWeight: '600' },
  emptyText: { fontSize: 12, color: colors.muted, paddingVertical: 8 },
  footnote: { fontSize: 10, color: colors.muted, marginTop: 4 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' },
  modalCard: { maxHeight: '90%', backgroundColor: colors.background, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: 28 },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 10 },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  choiceRow: { flexDirection: 'row', gap: 6 },
  choice: { flex: 1, minHeight: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.border, justifyContent: 'center', alignItems: 'center' },
  choiceActive: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  choiceText: { fontSize: 10, color: colors.muted, fontWeight: '600' },
  choiceTextActive: { color: colors.primaryForeground },
  toggleRow: { minHeight: 42, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  saveButton: { minHeight: 48, backgroundColor: colors.primary, borderRadius: 13, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  saveButtonText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
  optionRow: { minHeight: 52, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 10 },
  confirmCard: { backgroundColor: colors.card, borderRadius: 20, padding: 18, margin: 20, gap: 10 },
  actionRow: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginTop: 8 },
  deleteButton: { minHeight: 38, backgroundColor: colors.danger, paddingHorizontal: 14, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  deleteButtonText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.45 },
});
