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

type Account = { id: string; code: string; name: string; account_type: string; system_key: string | null; is_active: boolean };
type Expense = {
  id: string;
  expense_date: string;
  branch_name: string;
  vendor: string | null;
  description: string;
  amount: number;
  amount_paid: number;
  settlement_status: string;
  status: string;
  expense_account_id: string;
  paid_from_account_id: string | null;
};
type Journal = {
  id: string;
  entry_date: string;
  branch_name: string;
  status: string;
  source_type: string;
  description: string;
  cost_of_goods_complete: boolean | null;
};
type JournalLine = { journal_id: string; account_id: string; debit: number; credit: number };
type LedgerBalance = { account_id: string; debit: number; credit: number };
type Period = { id: string; period_start: string; period_end: string; status: 'OPEN' | 'CLOSED'; closed_at: string | null };
type OpeningBalance = { amount: string; side: 'debit' | 'credit' };

const localDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const monthRange = () => {
  const date = new Date();
  return {
    start: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`,
    end: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()).padStart(2, '0')}`,
  };
};
const isDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.getUTCFullYear() === Number(match[1]) && parsed.getUTCMonth() === Number(match[2]) - 1 && parsed.getUTCDate() === Number(match[3]);
};

export default function AccountingScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const initialRange = useMemo(monthRange, []);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [branches, setBranches] = useState<string[]>([]);
  const [selectedBranch, setSelectedBranch] = useState('__ALL__');
  const [periodStart, setPeriodStart] = useState(initialRange.start);
  const [periodEnd, setPeriodEnd] = useState(initialRange.end);
  const [appliedStart, setAppliedStart] = useState(initialRange.start);
  const [appliedEnd, setAppliedEnd] = useState(initialRange.end);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [journals, setJournals] = useState<Journal[]>([]);
  const [journalLines, setJournalLines] = useState<JournalLine[]>([]);
  const [ledgerBalances, setLedgerBalances] = useState<LedgerBalance[]>([]);
  const [period, setPeriod] = useState<Period | null>(null);
  const [earliestJournalDate, setEarliestJournalDate] = useState<string | null>(null);
  const [openingBalanceExists, setOpeningBalanceExists] = useState(false);
  const [canCreateExpense, setCanCreateExpense] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [canView, setCanView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expenseModal, setExpenseModal] = useState(false);
  const [paymentExpense, setPaymentExpense] = useState<Expense | null>(null);
  const [periodModal, setPeriodModal] = useState<'CLOSE' | 'REOPEN' | null>(null);
  const [openingModal, setOpeningModal] = useState(false);
  const [expenseDate, setExpenseDate] = useState(localDate());
  const [expenseBranch, setExpenseBranch] = useState('');
  const [vendor, setVendor] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseAccountId, setExpenseAccountId] = useState('');
  const [paidFromAccountId, setPaidFromAccountId] = useState('');
  const [paymentDate, setPaymentDate] = useState(localDate());
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [periodReason, setPeriodReason] = useState('');
  const [openingBalanceDate, setOpeningBalanceDate] = useState('');
  const [openingBalances, setOpeningBalances] = useState<Record<string, OpeningBalance>>({});

  const load = useCallback(async () => {
    if (!user) return;
    if (!isDate(appliedStart) || !isDate(appliedEnd) || appliedStart > appliedEnd) {
      Alert.alert('Invalid report period', 'Choose valid dates and make sure the end date is not before the start date.');
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setAccounts([]);
        setExpenses([]);
        setJournals([]);
        setJournalLines([]);
        setLedgerBalances([]);
        return;
      }

      const [viewAllowed, createAllowed, manageAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'accounting', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'accounting', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'accounting', 'approve'),
      ]);
      setCanView(viewAllowed);
      const ownerOrManager = workspace.role === 'owner' || workspace.role === 'manager';
      setCanCreateExpense(createAllowed && ownerOrManager);
      setCanManage(manageAllowed && ownerOrManager);
      if (!viewAllowed) {
        setAccounts([]);
        setExpenses([]);
        setJournals([]);
        setJournalLines([]);
        setLedgerBalances([]);
        return;
      }

      const [accountResult, branchResult] = await Promise.all([
        supabase.from('accounting_accounts').select('id,code,name,account_type,system_key,is_active')
          .eq('organization_id', workspace.organizationId).order('code'),
        supabase.rpc('get_accounting_branches', { _organization_id: workspace.organizationId }),
      ]);
      if (accountResult.error) throw accountResult.error;
      if (branchResult.error) throw branchResult.error;
      const nextAccounts = (accountResult.data ?? []) as Account[];
      const nextBranches = (branchResult.data ?? []).map((branch: { branch_name: string }) => branch.branch_name);
      const nextExpenses: Expense[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from('accounting_expenses')
          .select('id,expense_date,branch_name,vendor,description,amount,amount_paid,settlement_status,status,expense_account_id,paid_from_account_id')
          .eq('organization_id', workspace.organizationId)
          .gte('expense_date', appliedStart).lte('expense_date', appliedEnd)
          .order('expense_date', { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as Expense[];
        nextExpenses.push(...page);
        if (page.length < 1000) break;
      }
      const nextJournals: Journal[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from('accounting_journals')
          .select('id,entry_date,branch_name,status,source_type,description,cost_of_goods_complete')
          .eq('organization_id', workspace.organizationId)
          .gte('entry_date', appliedStart).lte('entry_date', appliedEnd)
          .eq('status', 'POSTED')
          .order('entry_date', { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as Journal[];
        nextJournals.push(...page);
        if (page.length < 1000) break;
      }
      let nextLines: JournalLine[] = [];
      if (nextJournals.length) {
        for (let offset = 0; offset < nextJournals.length; offset += 400) {
          const journalIds = nextJournals.slice(offset, offset + 400).map((journal) => journal.id);
          const { data, error } = await supabase.from('accounting_journal_lines')
            .select('journal_id,account_id,debit,credit')
            .eq('organization_id', workspace.organizationId)
            .in('journal_id', journalIds);
          if (error) throw error;
          nextLines.push(...((data ?? []) as JournalLine[]));
        }
      }
      const [periodResult, openingResult, earliestResult] = await Promise.all([
        supabase.from('accounting_periods').select('id,period_start,period_end,status,closed_at')
          .eq('organization_id', workspace.organizationId)
          .eq('period_start', appliedStart.slice(0, 7) + '-01')
          .maybeSingle(),
        supabase.from('accounting_journals').select('id')
          .eq('organization_id', workspace.organizationId).eq('source_type', 'OPENING_BALANCE').maybeSingle(),
        supabase.from('accounting_journals').select('entry_date')
          .eq('organization_id', workspace.organizationId).order('entry_date').limit(1).maybeSingle(),
      ]);
      if (periodResult.error) throw periodResult.error;
      if (openingResult.error) throw openingResult.error;
      if (earliestResult.error) throw earliestResult.error;
      let nextBalances: LedgerBalance[] = [];
      if (ownerOrManager && selectedBranch === '__ALL__' && appliedEnd <= localDate()) {
        const { data, error } = await supabase.rpc('get_accounting_balances', { _as_of: appliedEnd });
        if (error) throw error;
        nextBalances = (data ?? []) as LedgerBalance[];
      }
      setAccounts(nextAccounts);
      setBranches(nextBranches);
      setExpenses(nextExpenses);
      setJournals(nextJournals);
      setJournalLines(nextLines);
      setLedgerBalances(nextBalances);
      setPeriod((periodResult.data ?? null) as Period | null);
      setOpeningBalanceExists(Boolean(openingResult.data));
      setEarliestJournalDate(earliestResult.data?.entry_date ?? null);
      setExpenseAccountId((current) => current || nextAccounts.find((account) => account.system_key === 'other_expenses')?.id || '');
      setPaidFromAccountId((current) => current || nextAccounts.find((account) => account.system_key === 'cash')?.id || 'on_account');
      setPaymentAccountId((current) => current || nextAccounts.find((account) => account.system_key === 'cash')?.id || '');
      setExpenseBranch((current) => current || (workspace.branchName !== '__ALL__' ? workspace.branchName : '') || nextBranches[0] || 'Main');
      if (!openingBalanceDate && earliestResult.data?.entry_date) {
        const previous = new Date(`${earliestResult.data.entry_date}T00:00:00`);
        previous.setDate(previous.getDate() - 1);
        setOpeningBalanceDate(previous.toISOString().slice(0, 10));
      }
    } catch (error) {
      console.error('Could not load accounting data:', error);
      Alert.alert('Could not load accounting', friendlyErrorMessage(error, 'We couldn’t load the accounting ledger. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id, appliedStart, appliedEnd, selectedBranch]);

  useEffect(() => { void load(); }, [load]);

  const activeExpenseAccounts = accounts.filter((account) => account.is_active && account.account_type === 'EXPENSE' && account.system_key !== 'cost_of_goods_sold');
  const cashAccounts = accounts.filter((account) => account.is_active && ['cash', 'payment_clearing'].includes(account.system_key ?? ''));
  const openingAccounts = accounts.filter((account) => account.is_active && ['ASSET', 'LIABILITY', 'EQUITY'].includes(account.account_type) && account.system_key !== 'opening_equity');
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const visibleJournals = selectedBranch === '__ALL__' ? journals : journals.filter((journal) => journal.branch_name === selectedBranch);
  const visibleJournalIds = useMemo(() => new Set(visibleJournals.map((journal) => journal.id)), [visibleJournals]);
  const profitAndLoss = journalLines.reduce((totals, line) => {
    if (!visibleJournalIds.has(line.journal_id)) return totals;
    const accountType = accountById.get(line.account_id)?.account_type;
    if (accountType === 'REVENUE') totals.revenue += Number(line.credit) - Number(line.debit);
    if (accountType === 'EXPENSE') totals.expenses += Number(line.debit) - Number(line.credit);
    return totals;
  }, { revenue: 0, expenses: 0 });
  const visibleExpenses = selectedBranch === '__ALL__' ? expenses : expenses.filter((expense) => expense.branch_name === selectedBranch);
  const postedExpenses = visibleExpenses.filter((expense) => expense.status === 'POSTED');
  const unpaidBalance = postedExpenses.reduce((sum, expense) => sum + Math.max(Number(expense.amount) - Number(expense.amount_paid), 0), 0);
  const incompleteCostCount = visibleJournals.filter((journal) =>
    journal.source_type === 'ORDER_SALE' && journal.cost_of_goods_complete !== true,
  ).length;
  const trialBalanceRows = ledgerBalances.flatMap((row) => {
    const account = accountById.get(row.account_id);
    if (!account) return [];
    const debit = Number(row.debit || 0);
    const credit = Number(row.credit || 0);
    const debitNormal = ['ASSET', 'EXPENSE'].includes(account.account_type);
    return [{ account, debit, credit, balance: debitNormal ? debit - credit : credit - debit }];
  });
  const trialBalanceTotals = trialBalanceRows.reduce((totals, row) => ({
    debit: totals.debit + row.debit,
    credit: totals.credit + row.credit,
  }), { debit: 0, credit: 0 });
  const assetRows = trialBalanceRows.filter((row) => row.account.account_type === 'ASSET');
  const liabilityRows = trialBalanceRows.filter((row) => row.account.account_type === 'LIABILITY');
  const equityRows = trialBalanceRows.filter((row) => row.account.account_type === 'EQUITY');
  const currentEarnings = trialBalanceRows
    .filter((row) => ['REVENUE', 'EXPENSE'].includes(row.account.account_type))
    .reduce((sum, row) => sum + (row.account.account_type === 'REVENUE' ? row.balance : -row.balance), 0);
  const totalAssets = assetRows.reduce((sum, row) => sum + row.balance, 0);
  const totalLiabilities = liabilityRows.reduce((sum, row) => sum + row.balance, 0);
  const totalEquity = equityRows.reduce((sum, row) => sum + row.balance, 0) + currentEarnings;

  const applyPeriod = () => {
    if (!isDate(periodStart) || !isDate(periodEnd) || periodStart > periodEnd) {
      Alert.alert('Invalid report period', 'Choose valid dates and make sure the end date is not before the start date.');
      return;
    }
    setAppliedStart(periodStart);
    setAppliedEnd(periodEnd);
  };

  const resetExpenseForm = () => {
    setExpenseDate(localDate());
    setVendor('');
    setDescription('');
    setAmount('');
    setExpenseAccountId(activeExpenseAccounts[0]?.id ?? '');
    setPaidFromAccountId(cashAccounts[0]?.id ?? 'on_account');
  };

  const createExpense = async () => {
    if (!organizationId || !canCreateExpense) return;
    const numericAmount = Number(amount);
    if (!isDate(expenseDate) || !expenseBranch.trim() || !description.trim() || !expenseAccountId ||
      !Number.isFinite(numericAmount) || numericAmount <= 0 || Math.round(numericAmount * 100) !== numericAmount * 100) {
      Alert.alert('Check expense details', 'Choose a valid date, branch, description, expense account, and positive amount with at most two decimal places.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('post_accounting_expense', {
        _expense_date: expenseDate,
        _branch_name: expenseBranch,
        _vendor: vendor.trim(),
        _description: description.trim(),
        _amount: numericAmount,
        _expense_account_id: expenseAccountId,
        _paid_from_account_id: paidFromAccountId === 'on_account' ? null : paidFromAccountId,
      });
      if (error) throw error;
      setExpenseModal(false);
      resetExpenseForm();
      await load();
      Alert.alert('Expense posted', 'The expense and its journal entry were recorded.');
    } catch (error) {
      console.error('Could not post accounting expense:', error);
      Alert.alert('Could not post expense', friendlyErrorMessage(error, 'The expense could not be posted to the ledger.'));
    } finally {
      setBusy(false);
    }
  };

  const payExpense = async () => {
    if (!organizationId || !paymentExpense || !isDate(paymentDate)) return;
    const numericAmount = Number(paymentAmount);
    const due = Number(paymentExpense.amount) - Number(paymentExpense.amount_paid);
    if (!paymentAccountId || !Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > due || Math.round(numericAmount * 100) !== numericAmount * 100) {
      Alert.alert('Check payment amount', `Enter a positive amount up to the outstanding ${currency}${due.toLocaleString()}.`);
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('post_accounting_expense_payment', {
        _expense_id: paymentExpense.id,
        _payment_date: paymentDate,
        _paid_from_account_id: paymentAccountId,
        _amount: numericAmount,
      });
      if (error) throw error;
      setPaymentExpense(null);
      setPaymentAmount('');
      await load();
      Alert.alert('Payment posted', 'The payment and its journal entry were recorded.');
    } catch (error) {
      console.error('Could not post accounting expense payment:', error);
      Alert.alert('Could not post payment', friendlyErrorMessage(error, 'The expense payment could not be posted.'));
    } finally {
      setBusy(false);
    }
  };

  const voidExpense = (expense: Expense) => {
    Alert.alert('Void unpaid expense?', `${expense.description} will be reversed with an auditable journal entry.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Void expense',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(true);
            try {
              const { error } = await supabase.rpc('void_unpaid_accounting_expense', { _expense_id: expense.id });
              if (error) throw error;
              await load();
              Alert.alert('Expense voided', 'A reversing journal entry was recorded.');
            } catch (error) {
              console.error('Could not void unpaid expense:', error);
              Alert.alert('Could not void expense', friendlyErrorMessage(error, 'The expense could not be voided.'));
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  const managePeriod = async () => {
    if (!canManage || !periodModal) return;
    const monthStart = `${appliedStart.slice(0, 7)}-01`;
    if (periodReason.trim().length < 10 || periodReason.trim().length > 500) {
      Alert.alert('Reason required', 'Enter a reason between 10 and 500 characters.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('manage_accounting_period', {
        _period_start: monthStart,
        _action: periodModal,
        _reason: periodReason.trim(),
      });
      if (error) throw error;
      const action = periodModal;
      setPeriodModal(null);
      setPeriodReason('');
      await load();
      Alert.alert('Accounting period updated', action === 'CLOSE' ? 'The month has been closed.' : 'The month has been reopened.');
    } catch (error) {
      console.error('Could not update accounting period:', error);
      Alert.alert('Could not update period', friendlyErrorMessage(error, 'The accounting period could not be changed.'));
    } finally {
      setBusy(false);
    }
  };

  const saveOpeningBalances = async () => {
    if (!canManage || !isDate(openingBalanceDate)) {
      Alert.alert('Opening date required', 'Choose a valid opening balance date.');
      return;
    }
    const balances = Object.entries(openingBalances)
      .filter(([, value]) => value.amount.trim() !== '')
      .map(([accountId, value]) => {
        const amountValue = Number(value.amount);
        return { account_id: accountId, debit: value.side === 'debit' ? amountValue : 0, credit: value.side === 'credit' ? amountValue : 0 };
      });
    if (!balances.length || balances.some((balance) => !Number.isFinite(balance.debit + balance.credit) || balance.debit + balance.credit <= 0 || Math.round((balance.debit + balance.credit) * 100) !== (balance.debit + balance.credit) * 100)) {
      Alert.alert('Check balances', 'Enter at least one positive opening balance with no more than two decimal places.');
      return;
    }
    if (earliestJournalDate && openingBalanceDate >= earliestJournalDate) {
      Alert.alert('Choose an earlier date', `Opening balances must be dated before the first journal entry (${earliestJournalDate}).`);
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('set_accounting_opening_balances', {
        _opening_date: openingBalanceDate,
        _balances: balances,
      });
      if (error) throw error;
      setOpeningModal(false);
      setOpeningBalances({});
      await load();
      Alert.alert('Opening balances recorded', 'The opening balances were added to the accounting ledger.');
    } catch (error) {
      console.error('Could not record opening balances:', error);
      Alert.alert('Could not save opening balances', friendlyErrorMessage(error, 'Opening balances could not be recorded.'));
    } finally {
      setBusy(false);
    }
  };

  const money = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const exportLedger = async () => {
    try {
      const journalById = new Map(visibleJournals.map((journal) => [journal.id, journal]));
      const rows = journalLines.flatMap((line) => {
        const journal = journalById.get(line.journal_id);
        const account = accountById.get(line.account_id);
        if (!journal || !account) return [];
        return [[
          journal.entry_date,
          journal.branch_name,
          journal.id,
          journal.source_type,
          journal.description,
          account.code,
          account.name,
          account.account_type,
          line.debit,
          line.credit,
        ]];
      });
      await shareCsv('stallo-accounting-ledger.csv', [
        ['Date', 'Branch', 'Journal ID', 'Source', 'Description', 'Account code', 'Account', 'Account type', 'Debit', 'Credit'],
        ...rows,
      ], 'Export accounting ledger');
    } catch (error) {
      Alert.alert('Could not export ledger', friendlyErrorMessage(error, 'The accounting ledger could not be shared.'));
    }
  };
  const openNewExpense = () => {
    resetExpenseForm();
    setExpenseModal(true);
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Accounting</Text><Text style={styles.subtitle}>Ledger, expenses and cash obligations</Text></View>
        {canCreateExpense && <Pressable onPress={openNewExpense} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="add" size={23} color={iconTileColors.foreground(colors.onPrimary)} /></Pressable>}
      </View>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Report period</Text>
          <View style={styles.dateRow}>
            <View style={{ flex: 1 }}><Text style={styles.label}>From</Text><TextInput value={periodStart} onChangeText={setPeriodStart} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} /></View>
            <View style={{ flex: 1 }}><Text style={styles.label}>To</Text><TextInput value={periodEnd} onChangeText={setPeriodEnd} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} /></View>
          </View>
          <Pressable onPress={() => void exportLedger()} style={styles.smallButton}><Text style={styles.smallButtonText}>Export ledger CSV</Text></Pressable>
          <Pressable onPress={applyPeriod} style={styles.smallButton}><Text style={styles.smallButtonText}>Apply period</Text></Pressable>
          <Text style={styles.label}>Branch</Text>
          <View style={styles.choiceRow}>
            <Choice label="All branches" selected={selectedBranch === '__ALL__'} onPress={() => setSelectedBranch('__ALL__')} />
            {branches.map((branch) => <Choice key={branch} label={branch} selected={selectedBranch === branch} onPress={() => setSelectedBranch(branch)} />)}
          </View>
        </View>

        {loading ? <Text style={styles.muted}>Loading ledger and expense records…</Text> : !canView ? (
          <View style={styles.card}><Text style={styles.sectionTitle}>Accounting access required</Text><Text style={styles.muted}>Ask an organization owner to grant accounting view permission.</Text></View>
        ) : (
          <>
            <View style={styles.summaryGrid}>
              <Summary label="Ledger revenue" value={money(profitAndLoss.revenue)} />
              <Summary label="Ledger expenses" value={money(profitAndLoss.expenses)} />
              <Summary label="Operating result" value={money(profitAndLoss.revenue - profitAndLoss.expenses)} />
              <Summary label="Outstanding bills" value={money(unpaidBalance)} />
            </View>
            {incompleteCostCount > 0 && <View style={styles.noticeCard}><Text style={styles.noticeText}>{incompleteCostCount} sale journal{incompleteCostCount === 1 ? '' : 's'} in this period lack complete cost-of-goods data. Profit figures may be incomplete.</Text></View>}

            {trialBalanceRows.length > 0 && selectedBranch === '__ALL__' && (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Trial balance through {appliedEnd}</Text>
                <Text style={styles.muted}>Organization-wide balances from posted journal entries.</Text>
                {trialBalanceRows.map((row) => (
                  <View key={row.account.id} style={styles.trialRow}>
                    <View style={{ flex: 1 }}><Text style={styles.expenseName}>{row.account.code} · {row.account.name}</Text><Text style={styles.muted}>Dr {money(row.debit)} · Cr {money(row.credit)}</Text></View>
                    <Text style={styles.expenseValue}>{money(row.balance)}</Text>
                  </View>
                ))}
                <View style={styles.trialTotal}><Text style={styles.label}>Total debits / credits</Text><Text style={styles.expenseValue}>{money(trialBalanceTotals.debit)} / {money(trialBalanceTotals.credit)}</Text></View>
              </View>
            )}
            {trialBalanceRows.length > 0 && selectedBranch === '__ALL__' && (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Balance sheet as of {appliedEnd}</Text>
                <Text style={styles.muted}>Unclosed cumulative earnings are included in equity.</Text>
                {assetRows.map((row) => <View key={row.account.id} style={styles.balanceSheetRow}><Text style={styles.label}>{row.account.name}</Text><Text style={styles.expenseValue}>{money(row.balance)}</Text></View>)}
                <View style={styles.trialTotal}><Text style={styles.label}>Total assets</Text><Text style={styles.expenseValue}>{money(totalAssets)}</Text></View>
                {liabilityRows.map((row) => <View key={row.account.id} style={styles.balanceSheetRow}><Text style={styles.label}>{row.account.name}</Text><Text style={styles.expenseValue}>{money(row.balance)}</Text></View>)}
                {equityRows.map((row) => <View key={row.account.id} style={styles.balanceSheetRow}><Text style={styles.label}>{row.account.name}</Text><Text style={styles.expenseValue}>{money(row.balance)}</Text></View>)}
                <View style={styles.balanceSheetRow}><Text style={styles.label}>Cumulative earnings</Text><Text style={styles.expenseValue}>{money(currentEarnings)}</Text></View>
                <View style={styles.trialTotal}><Text style={styles.label}>Liabilities + equity</Text><Text style={styles.expenseValue}>{money(totalLiabilities + totalEquity)}</Text></View>
                <Text style={Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.005 ? styles.balanced : styles.unbalanced}>
                  {Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.005 ? 'Balanced' : `Out of balance by ${money(totalAssets - totalLiabilities - totalEquity)}`}
                </Text>
              </View>
            )}

            <View style={styles.sectionHeading}>
              <View style={{ flex: 1 }}><Text style={styles.sectionTitle}>Expenses</Text><Text style={styles.muted}>{postedExpenses.length} posted · {visibleExpenses.filter((expense) => expense.status === 'VOID').length} voided</Text></View>
              {canCreateExpense && <Pressable onPress={openNewExpense} style={styles.smallButton}><Text style={styles.smallButtonText}>+ Record expense</Text></Pressable>}
            </View>
            {visibleExpenses.length === 0 ? <View style={styles.card}><Text style={styles.muted}>No expenses in this period.</Text></View> : visibleExpenses.map((expense) => {
              const outstanding = Math.max(Number(expense.amount) - Number(expense.amount_paid), 0);
              return (
                <View key={expense.id} style={styles.expenseCard}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.expenseName}>{expense.description}</Text>
                    <Text style={styles.muted}>{expense.vendor ? `${expense.vendor} · ` : ''}{expense.expense_date} · {expense.branch_name}</Text>
                    <Text style={styles.muted}>{accountById.get(expense.expense_account_id)?.name ?? 'Expense account'} · {expense.status === 'VOID' ? 'Voided' : expense.settlement_status.toLowerCase()}</Text>
                  </View>
                  <View style={styles.expenseAmount}>
                    <Text style={styles.expenseValue}>{money(Number(expense.amount))}</Text>
                    {expense.status === 'POSTED' && outstanding > 0 && <Text style={styles.due}>Due {money(outstanding)}</Text>}
                    {expense.status === 'POSTED' && outstanding > 0 && canManage && <Pressable onPress={() => { setPaymentExpense(expense); setPaymentAmount(String(outstanding)); setPaymentDate(localDate()); }} style={styles.actionPill}><Text style={styles.actionText}>Pay</Text></Pressable>}
                    {expense.status === 'POSTED' && Number(expense.amount_paid) === 0 && canManage && <Pressable onPress={() => voidExpense(expense)} style={styles.actionPill}><Text style={styles.dangerText}>Void</Text></Pressable>}
                  </View>
                </View>
              );
            })}

            {canManage && (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Period controls</Text>
                <Text style={styles.muted}>{period ? `${period.period_start} – ${period.period_end} · ${period.status.toLowerCase()}` : `${appliedStart.slice(0, 7)} is currently open`}</Text>
                <View style={styles.choiceRow}>
                  {period?.status === 'CLOSED'
                    ? <Pressable onPress={() => setPeriodModal('REOPEN')} style={styles.smallButton}><Text style={styles.smallButtonText}>Reopen month</Text></Pressable>
                    : <Pressable onPress={() => setPeriodModal('CLOSE')} style={styles.smallButton}><Text style={styles.smallButtonText}>Close month</Text></Pressable>}
                  {!openingBalanceExists && <Pressable onPress={() => setOpeningModal(true)} style={styles.smallButton}><Text style={styles.smallButtonText}>Set opening balances</Text></Pressable>}
                </View>
                <Text style={styles.footnote}>Closed periods block new journal postings. Reopening or closing requires a reason and is audited.</Text>
              </View>
            )}
          </>
        )}
      </ScrollView>

      <Modal visible={expenseModal} transparent animationType="slide" onRequestClose={() => !busy && setExpenseModal(false)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Record expense" close={() => setExpenseModal(false)} />
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>Date</Text><TextInput value={expenseDate} onChangeText={setExpenseDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} />
            <Text style={styles.label}>Branch</Text><View style={styles.choiceRow}>{(branches.length ? branches : ['Main']).map((branch) => <Choice key={branch} label={branch} selected={expenseBranch === branch} onPress={() => setExpenseBranch(branch)} />)}</View>
            <Text style={styles.label}>Description</Text><TextInput value={description} onChangeText={setDescription} placeholder="What was purchased?" style={styles.input} />
            <Text style={styles.label}>Vendor (optional)</Text><TextInput value={vendor} onChangeText={setVendor} placeholder="Supplier or payee" style={styles.input} />
            <Text style={styles.label}>Amount ({currency})</Text><TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" style={styles.input} />
            <Text style={styles.label}>Expense account</Text>{activeExpenseAccounts.map((account) => <Choice key={account.id} label={`${account.code} · ${account.name}`} selected={expenseAccountId === account.id} onPress={() => setExpenseAccountId(account.id)} />)}
            <Text style={styles.label}>Paid from</Text>
            <Choice label="On account (unpaid)" selected={paidFromAccountId === 'on_account'} onPress={() => setPaidFromAccountId('on_account')} />
            {cashAccounts.map((account) => <Choice key={account.id} label={account.name} selected={paidFromAccountId === account.id} onPress={() => setPaidFromAccountId(account.id)} />)}
          </ScrollView>
          <ModalActions cancel={() => setExpenseModal(false)} submit={() => void createExpense()} busy={busy} submitLabel="Post expense" />
        </View></View>
      </Modal>

      <Modal visible={Boolean(paymentExpense)} transparent animationType="slide" onRequestClose={() => !busy && setPaymentExpense(null)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Pay expense" close={() => setPaymentExpense(null)} />
          <Text style={styles.muted}>{paymentExpense?.description}</Text>
          <Text style={styles.label}>Payment date</Text><TextInput value={paymentDate} onChangeText={setPaymentDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} />
          <Text style={styles.label}>Amount (remaining {paymentExpense ? money(Number(paymentExpense.amount) - Number(paymentExpense.amount_paid)) : money(0)})</Text><TextInput value={paymentAmount} onChangeText={setPaymentAmount} keyboardType="decimal-pad" style={styles.input} />
          <Text style={styles.label}>Paid from</Text>{cashAccounts.map((account) => <Choice key={account.id} label={account.name} selected={paymentAccountId === account.id} onPress={() => setPaymentAccountId(account.id)} />)}
          <ModalActions cancel={() => setPaymentExpense(null)} submit={() => void payExpense()} busy={busy} submitLabel="Post payment" />
        </View></View>
      </Modal>

      <Modal visible={Boolean(periodModal)} transparent animationType="slide" onRequestClose={() => !busy && setPeriodModal(null)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title={periodModal === 'CLOSE' ? 'Close accounting period' : 'Reopen accounting period'} close={() => setPeriodModal(null)} />
          <Text style={styles.muted}>{appliedStart.slice(0, 7)} · reason is recorded in the period audit history.</Text>
          <Text style={styles.label}>Reason (10–500 characters)</Text><TextInput value={periodReason} onChangeText={setPeriodReason} multiline style={[styles.input, styles.multiline]} />
          <ModalActions cancel={() => setPeriodModal(null)} submit={() => void managePeriod()} busy={busy} submitLabel={periodModal === 'CLOSE' ? 'Close month' : 'Reopen month'} />
        </View></View>
      </Modal>

      <Modal visible={openingModal} transparent animationType="slide" onRequestClose={() => !busy && setOpeningModal(false)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Set opening balances" close={() => setOpeningModal(false)} />
          <Text style={styles.muted}>Enter asset, liability, and equity balances as of a date before the first journal entry. The ledger will balance the difference to opening equity.</Text>
          <Text style={styles.label}>Opening date</Text><TextInput value={openingBalanceDate} onChangeText={setOpeningBalanceDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} />
          <ScrollView style={styles.openingList} keyboardShouldPersistTaps="handled">
            {openingAccounts.map((account) => {
              const value = openingBalances[account.id] ?? { amount: '', side: account.account_type === 'ASSET' ? 'debit' as const : 'credit' as const };
              return <View key={account.id} style={styles.openingAccount}>
                <View style={{ flex: 1 }}><Text style={styles.expenseName}>{account.code} · {account.name}</Text><Text style={styles.muted}>{account.account_type.toLowerCase()}</Text></View>
                <View style={styles.balanceSide}>
                  <Pressable onPress={() => setOpeningBalances((current) => ({ ...current, [account.id]: { ...value, side: 'debit' } }))} style={[styles.sideButton, value.side === 'debit' && styles.sideActive]}><Text style={styles.sideText}>Dr</Text></Pressable>
                  <Pressable onPress={() => setOpeningBalances((current) => ({ ...current, [account.id]: { ...value, side: 'credit' } }))} style={[styles.sideButton, value.side === 'credit' && styles.sideActive]}><Text style={styles.sideText}>Cr</Text></Pressable>
                  <TextInput value={value.amount} onChangeText={(amountValue) => setOpeningBalances((current) => ({ ...current, [account.id]: { ...value, amount: amountValue } }))} keyboardType="decimal-pad" placeholder="0.00" style={styles.balanceInput} />
                </View>
              </View>;
            })}
          </ScrollView>
          <ModalActions cancel={() => setOpeningModal(false)} submit={() => void saveOpeningBalances()} busy={busy} submitLabel="Record opening balances" />
        </View></View>
      </Modal>
    </SafeAreaView>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable onPress={onPress} style={[styles.choice, selected && styles.choiceActive]}><Text style={[styles.choiceText, selected && styles.choiceTextActive]}>{label}</Text></Pressable>;
}
function Summary({ label, value }: { label: string; value: string }) {
  return <View style={styles.summary}><Text style={styles.summaryLabel}>{label}</Text><Text style={styles.summaryValue}>{value}</Text></View>;
}
function ModalHeader({ title, close }: { title: string; close: () => void }) {
  return <View style={styles.modalHeader}><Text style={styles.modalTitle}>{title}</Text><Pressable onPress={close}><Ionicons name="close" size={21} color={colors.muted} /></Pressable></View>;
}
function ModalActions({ cancel, submit, busy, submitLabel }: { cancel: () => void; submit: () => void; busy: boolean; submitLabel: string }) {
  return <View style={styles.modalActions}><Pressable onPress={cancel} disabled={busy} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable onPress={submit} disabled={busy} style={[styles.submit, busy && styles.disabled]}><Text style={styles.submitText}>{busy ? 'Saving…' : submitLabel}</Text></Pressable></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 8, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  add: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 14, gap: 11, paddingBottom: 38 },
  card: { padding: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, gap: 8 },
  sectionTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 },
  muted: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  label: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 7, marginBottom: 4 },
  input: { minHeight: 44, paddingHorizontal: 11, paddingVertical: 9, borderRadius: 11, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, color: colors.text, fontSize: 13 },
  multiline: { minHeight: 78, textAlignVertical: 'top' },
  dateRow: { flexDirection: 'row', gap: 8 },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { minHeight: 32, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 9, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, marginTop: 4 },
  choiceActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  choiceText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  choiceTextActive: { color: colors.primaryForeground },
  smallButton: { minHeight: 36, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.primarySoft },
  smallButtonText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '700' },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  noticeCard: { padding: 12, borderRadius: 12, backgroundColor: colors.warningSoft, borderWidth: 1, borderColor: colors.warning },
  noticeText: { color: colors.text, fontSize: 11, lineHeight: 16 },
  trialRow: { minHeight: 49, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  balanceSheetRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  trialTotal: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: colors.border, marginTop: 4 },
  balanced: { color: colors.success, fontSize: 11, fontWeight: '700', textAlign: 'right', marginTop: 5 },
  unbalanced: { color: colors.danger, fontSize: 11, fontWeight: '700', textAlign: 'right', marginTop: 5 },
  summary: { width: '48%', flexGrow: 1, minHeight: 75, justifyContent: 'center', padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  summaryLabel: { color: colors.muted, fontSize: 10 },
  summaryValue: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 5 },
  expenseCard: { minHeight: 83, padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', gap: 8 },
  expenseName: { color: colors.text, fontSize: 12, fontWeight: '700' },
  expenseAmount: { alignItems: 'flex-end', gap: 4 },
  expenseValue: { color: colors.primaryForeground, fontSize: 13, fontWeight: '700' },
  due: { color: colors.danger, fontSize: 10 },
  actionPill: { minHeight: 27, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.primarySoft, paddingHorizontal: 8 },
  actionText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '700' },
  dangerText: { color: colors.danger, fontSize: 10, fontWeight: '700' },
  footnote: { color: colors.muted, fontSize: 10, lineHeight: 15 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modal: { maxHeight: '93%', padding: 17, paddingBottom: 25, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: colors.surfaceElevated },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  modalActions: { flexDirection: 'row', gap: 9, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancel: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  submit: { flex: 1.5, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primary },
  submitText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  openingList: { maxHeight: 380, marginTop: 8 },
  openingAccount: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  balanceSide: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  sideButton: { width: 28, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: 7, backgroundColor: colors.backgroundSecondary },
  sideActive: { backgroundColor: colors.primarySoft },
  sideText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '700' },
  balanceInput: { width: 76, minHeight: 38, paddingHorizontal: 6, borderRadius: 8, borderWidth: 1, borderColor: colors.border, color: colors.text, backgroundColor: colors.backgroundSecondary, textAlign: 'right', fontSize: 11 },
});
