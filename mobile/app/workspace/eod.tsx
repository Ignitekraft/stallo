import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from '../../src/AppIcon';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { useAuth } from '../../src/auth';
import { colors, useIconTileColors } from '../../src/theme';
import { supabase } from '../../src/supabase';
import { getNativeWorkspace } from '../../src/workspace';
import { hasNativePermission } from '../../src/access';
import { friendlyErrorMessage } from '../../src/errorHandling';
import { shareCsv } from '../../src/shareCsv';

type Session = {
  id: string;
  opening_balance: number;
  opened_at: string;
  status: string;
};

type Sale = {
  id: string;
  total_amount: number;
  payment_method: string | null;
  created_at: string;
  created_by: string | null;
};

type SessionReport = {
  id: string;
  user_id: string;
  branch_name: string;
  status: string;
  opening_balance: number;
  expected_cash: number | null;
  closing_balance: number | null;
  variance: number | null;
  opened_at: string;
  closed_at: string | null;
  notes: string | null;
};

function localDateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isValidDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3]);
}

export default function EndOfDayScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [branchName, setBranchName] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [currency, setCurrency] = useState('₦');
  const [date, setDate] = useState(() => localDateKey(new Date()));
  const [reportDate, setReportDate] = useState(() => localDateKey(new Date()));
  const [session, setSession] = useState<Session | null>(null);
  const [sales, setSales] = useState<Sale[]>([]);
  const [sessionRows, setSessionRows] = useState<SessionReport[]>([]);
  const [sessionCash, setSessionCash] = useState(0);
  const [openingCash, setOpeningCash] = useState('0');
  const [countedCash, setCountedCash] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendingReport, setSendingReport] = useState(false);
  const [autoSendReport, setAutoSendReport] = useState(false);
  const [canView, setCanView] = useState(false);
  const [canOpenSession, setCanOpenSession] = useState(false);
  const [canCloseSession, setCanCloseSession] = useState(false);
  const [canViewSettings, setCanViewSettings] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency);
      if (!workspace.organizationId) {
        setSession(null);
        setSales([]);
        setSessionRows([]);
        setSessionCash(0);
        setBranches([]);
        setAutoSendReport(false);
        setCanView(false);
        setCanOpenSession(false);
        setCanCloseSession(false);
        return;
      }

      if (!isValidDate(reportDate)) throw new Error('Choose a valid report date.');
      const [viewAllowed, eodCreateAllowed, eodEditAllowed, eodApproveAllowed, posViewAllowed, posCreateAllowed, posEditAllowed, ordersCreateAllowed, settingsViewAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'end_of_day', 'approve'),
        hasNativePermission(user.id, workspace.organizationId, 'pos', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'pos', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'pos', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'orders', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'settings', 'view'),
      ]);
      setCanView(viewAllowed);
      setCanOpenSession(eodCreateAllowed || posCreateAllowed || ordersCreateAllowed);
      setCanCloseSession(eodEditAllowed || eodApproveAllowed || posEditAllowed);
      setCanViewSettings(settingsViewAllowed || posViewAllowed);
      if (!viewAllowed) {
        setSession(null);
        setSales([]);
        setSessionRows([]);
        setSessionCash(0);
        setErrorMessage('You need end-of-day view permission to see this report.');
        return;
      }

      const selectedBranch = branchName || workspace.branchName;
      if (!branchName) setBranchName(selectedBranch);
      const start = new Date(`${reportDate}T00:00:00`);
      if (!Number.isFinite(start.getTime())) throw new Error('Choose a valid report date.');
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      const sessionRequest = selectedBranch === '__ALL__'
        ? null
        : supabase.from('cash_sessions')
          .select('id,opening_balance,opened_at,status')
          .eq('organization_id', workspace.organizationId)
          .eq('user_id', user.id)
          .eq('branch_name', selectedBranch)
          .eq('status', 'OPEN')
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle();

      const [loadedSales, loadedSessionRows, sessionResult, settingsResult, branchResult] = await Promise.all([
        (async () => {
          const rows: Sale[] = [];
          for (let offset = 0; ; offset += 1000) {
            let request = supabase.from('orders')
              .select('id,total_amount,payment_method,created_at,created_by')
              .eq('organization_id', workspace.organizationId)
              .eq('status', 'PAID')
              .gte('created_at', start.toISOString())
              .lt('created_at', end.toISOString())
              .order('created_at', { ascending: false })
              .range(offset, offset + 999);
            if (selectedBranch !== '__ALL__') request = request.eq('branch_name', selectedBranch);
            const result = await request;
            if (result.error) throw result.error;
            const page = (result.data ?? []) as Sale[];
            rows.push(...page);
            if (page.length < 1000) break;
          }
          return rows;
        })(),
        (async () => {
          const rows = new Map<string, SessionReport>();
          for (let offset = 0; ; offset += 1000) {
            let request = supabase.from('cash_sessions')
              .select('id,user_id,branch_name,status,opening_balance,expected_cash,closing_balance,variance,opened_at,closed_at,notes')
              .eq('organization_id', workspace.organizationId)
              .or(`and(opened_at.gte.${start.toISOString()},opened_at.lt.${end.toISOString()}),and(closed_at.gte.${start.toISOString()},closed_at.lt.${end.toISOString()})`)
              .order('opened_at', { ascending: false })
              .range(offset, offset + 999);
            if (selectedBranch !== '__ALL__') request = request.eq('branch_name', selectedBranch);
            const result = await request;
            if (result.error) throw result.error;
            const page = (result.data ?? []) as SessionReport[];
            page.forEach((row) => rows.set(row.id, row));
            if (page.length < 1000) break;
          }
          return [...rows.values()];
        })(),
        sessionRequest ?? Promise.resolve({ data: null, error: null }),
        canViewSettings
          ? supabase.from('organization_settings').select('auto_send_eod_report')
            .eq('organization_id', workspace.organizationId).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase.rpc('get_end_of_day_branches', { _organization_id: workspace.organizationId }),
      ]);
      if (sessionResult.error) throw sessionResult.error;
      if (settingsResult.error) throw settingsResult.error;
      if (branchResult.error) throw branchResult.error;
      setAutoSendReport(settingsResult.data?.auto_send_eod_report === true);
      setBranches((branchResult.data ?? []).map((branch: { branch_name: string }) => branch.branch_name));
      const activeSession = sessionResult.data as Session | null;
      setSales(loadedSales);
      setSessionRows(loadedSessionRows);
      setSession(activeSession);

      if (activeSession) {
        let totalSessionCash = 0;
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await supabase.from('orders')
            .select('total_amount')
            .eq('organization_id', workspace.organizationId)
            .eq('cash_session_id', activeSession.id)
            .eq('payment_method', 'CASH')
            .eq('status', 'PAID')
            .range(offset, offset + 999);
          if (error) throw error;
          const page = data ?? [];
          totalSessionCash += page.reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
          if (page.length < 1000) break;
        }
        setSessionCash(totalSessionCash);
      } else {
        setSessionCash(0);
      }
    } catch (error) {
      console.error('Could not load end-of-day report:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load the end-of-day report. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [reportDate, branchName, canViewSettings, user?.id]);

  useEffect(() => { void load(); }, [load]);

  const summary = useMemo(() => {
    const result = { total: 0, cash: 0, other: 0, count: sales.length };
    for (const sale of sales) {
      const total = Number(sale.total_amount || 0);
      result.total += total;
      if (sale.payment_method === 'CASH') result.cash += total;
      else result.other += total;
    }
    return result;
  }, [sales]);
  const staffSummary = useMemo(() => {
    const staff = new Map<string, { count: number; total: number }>();
    for (const sale of sales) {
      const id = sale.created_by ?? 'unknown';
      const entry = staff.get(id) ?? { count: 0, total: 0 };
      entry.count += 1;
      entry.total += Number(sale.total_amount || 0);
      staff.set(id, entry);
    }
    return [...staff.entries()].sort((a, b) => b[1].total - a[1].total);
  }, [sales]);

  const formatAmount = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const expectedCash = Number(session?.opening_balance || 0) + sessionCash;

  const openSession = async () => {
    if (!canOpenSession) {
      Alert.alert('Permission required', 'You don’t have permission to open a cash session.');
      return;
    }
    if (!organizationId || branchName === '__ALL__') {
      Alert.alert('Branch required', 'Set up a business branch before opening a cash session.');
      return;
    }
    if (!branches.includes(branchName)) {
      Alert.alert('Active branch required', 'Choose an active branch before opening a cash session.');
      return;
    }
    const amount = Number(openingCash);
    if (!Number.isFinite(amount) || amount < 0) {
      Alert.alert('Check opening cash', 'Enter a valid opening cash amount.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('open_cash_session', {
        _branch_name: branchName,
        _opening_balance: amount,
      });
      if (error) throw error;
      setOpeningCash('0');
      await load();
    } catch (error) {
      console.error('Could not open cash session:', error);
      Alert.alert('Could not open session', friendlyErrorMessage(error, 'We couldn’t open your cash session. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const closeSession = async () => {
    if (!session) return;
    if (!canCloseSession) {
      Alert.alert('Permission required', 'You don’t have permission to close this cash session.');
      return;
    }
    const amount = Number(countedCash);
    if (!Number.isFinite(amount) || amount < 0) {
      Alert.alert('Check counted cash', 'Enter the amount of cash in the drawer.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('close_cash_session', {
        _session_id: session.id,
        _counted_cash: amount,
        _notes: notes.trim() || null,
      });
      if (error) throw error;
      const variance = amount - expectedCash;
      setCountedCash('');
      setNotes('');
      await load();
      let reportNotice = '';
      if (autoSendReport) {
        try {
          reportNotice = `\n\n${await deliverReport(localDateKey(new Date()))}`;
        } catch (error) {
          console.error('Cash session closed, but the automatic report could not be sent:', error);
          reportNotice = '\n\nThe report could not be emailed. You can try again from this screen.';
        }
      }
      Alert.alert('Session closed', `Expected cash: ${formatAmount(expectedCash)}\nCounted cash: ${formatAmount(amount)}\nVariance: ${formatAmount(variance)}${reportNotice}`);
    } catch (error) {
      console.error('Could not close cash session:', error);
      Alert.alert('Could not close session', friendlyErrorMessage(error, 'We couldn’t close your cash session. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const deliverReport = async (targetDate: string) => {
    if (!organizationId || !isValidDate(targetDate)) {
      Alert.alert('Report unavailable', 'Choose a valid report date and workspace before sending.');
      throw new Error('A valid report date and workspace are required.');
    }
    const { data, error } = await supabase.functions.invoke('send-eod-report', {
      body: { organizationId, date: targetDate },
    });
    if (error) throw error;
    const result = data as { alreadySent?: boolean } | null;
    return result?.alreadySent ? 'The report had already been sent for this date.' : 'The end-of-day report was emailed successfully.';
  };

  const sendReport = async () => {
    if (!canView) return;
    setSendingReport(true);
    try {
      const message = await deliverReport(reportDate);
      const alreadySent = message.startsWith('The report had already been sent');
      Alert.alert(alreadySent ? 'Report already sent' : 'Report sent', message);
    } catch (error) {
      console.error('Could not send end-of-day report:', error);
      Alert.alert('Could not send report', friendlyErrorMessage(error, 'The end-of-day report could not be emailed.'));
    } finally {
      setSendingReport(false);
    }
  };
  const exportReport = async () => {
    try {
      await shareCsv('stallo-end-of-day.csv', [
        ['Record type', 'Report date', 'Branch', 'ID', 'Payment method', 'Total', 'Staff ID', 'Status', 'Opening cash', 'Expected cash', 'Counted cash', 'Variance', 'Opened at', 'Closed at', 'Notes', 'Created at'],
        ...sales.map((sale) => ['Sale', reportDate, branchName, sale.id, sale.payment_method ?? '', sale.total_amount, sale.created_by ?? '', '', '', '', '', '', '', '', '', sale.created_at]),
        ...sessionRows.map((row) => ['Cash session', reportDate, row.branch_name, row.id, '', '', row.user_id, row.status, row.opening_balance, row.expected_cash ?? '', row.closing_balance ?? '', row.variance ?? '', row.opened_at, row.closed_at ?? '', row.notes ?? '', '']),
      ], 'Export end-of-day report');
    } catch (error) {
      Alert.alert('Could not export report', friendlyErrorMessage(error, 'The end-of-day report could not be shared.'));
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/more')} style={styles.back} />
        <View style={styles.headerCopy}>
          <Text style={styles.title}>End of day</Text>
          <Text style={styles.subtitle}>{!branchName ? 'Loading branch…' : branchName === '__ALL__' ? 'All branches' : branchName}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh end-of-day report" onPress={() => { setRefreshing(true); void load(); }} style={[styles.refresh, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
          <Ionicons name="refresh" size={19} color={iconTileColors.foreground(colors.primaryForeground)} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}>
        <View style={styles.dateCard}>
          <Text style={styles.sectionTitle}>Daily report</Text>
          {canView && <View style={styles.branchFilters}>
            {[['__ALL__', 'All branches'], ...branches.map((branch) => [branch, branch] as [string, string])].map(([value, label]) => (
              <Pressable key={value} onPress={() => setBranchName(value)} style={[styles.branchChip, branchName === value && styles.branchChipActive]}>
                <Text style={[styles.branchChipText, branchName === value && styles.branchChipTextActive]}>{label}</Text>
              </Pressable>
            ))}
          </View>}
          <TextInput value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} />
          {!isValidDate(date) && <Text style={styles.inlineError}>Enter a valid date in YYYY-MM-DD format.</Text>}
          <Pressable disabled={!isValidDate(date)} onPress={() => setReportDate(date)} style={[styles.primaryButton, !isValidDate(date) && styles.disabled]}><Text style={styles.primaryButtonText}>Update report</Text></Pressable>
          {canView && <Pressable onPress={() => void exportReport()} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>Export report CSV</Text></Pressable>}
          <Pressable disabled={!canView || sendingReport || !organizationId || !isValidDate(reportDate)} onPress={() => void sendReport()} style={[styles.secondaryButton, (!canView || sendingReport || !organizationId || !isValidDate(reportDate)) && styles.disabled]}><Text style={styles.secondaryButtonText}>{sendingReport ? 'Sending report…' : 'Email end-of-day report'}</Text></Pressable>
        </View>
        {loading ? <View style={styles.loading}><Text style={styles.muted}>Loading your closeout…</Text></View> : errorMessage ? (
          <View style={styles.errorCard}><Text style={styles.errorText}>{errorMessage}</Text><Pressable onPress={() => void load()} style={styles.retry}><Text style={styles.retryText}>Try again</Text></Pressable></View>
        ) : (
          <>
            <View style={styles.summaryGrid}>
              <Summary label="Paid sales" value={formatAmount(summary.total)} />
              <Summary label="Orders" value={summary.count.toLocaleString()} />
              <Summary label="Cash" value={formatAmount(summary.cash)} />
              <Summary label="Other methods" value={formatAmount(summary.other)} />
            </View>
            {session ? (
              <View style={styles.sessionCard}>
                <View style={styles.sectionHeading}>
                  <View><Text style={styles.sectionTitle}>Cash session open</Text><Text style={styles.muted}>Started {new Date(session.opened_at).toLocaleString()}</Text></View>
                  <View style={styles.openBadge}><Text style={styles.openBadgeText}>OPEN</Text></View>
                </View>
                <View style={styles.cashRow}><Text style={styles.label}>Opening cash</Text><Text style={styles.value}>{formatAmount(Number(session.opening_balance))}</Text></View>
                <View style={styles.cashRow}><Text style={styles.label}>Cash sales</Text><Text style={styles.value}>{formatAmount(sessionCash)}</Text></View>
                <View style={[styles.cashRow, styles.expectedRow]}><Text style={styles.expectedLabel}>Expected drawer</Text><Text style={styles.expectedValue}>{formatAmount(expectedCash)}</Text></View>
                <Text style={styles.fieldLabel}>Counted cash</Text>
                <TextInput value={countedCash} onChangeText={setCountedCash} keyboardType="decimal-pad" placeholder="Cash in drawer" style={styles.input} />
                <Text style={styles.fieldLabel}>Closeout notes (optional)</Text>
                <TextInput value={notes} onChangeText={setNotes} placeholder="Explain any variance" style={[styles.input, styles.notesInput]} multiline />
                {!canCloseSession && <Text style={styles.muted}>You can view this session but do not have permission to close it.</Text>}
                <Pressable disabled={!canCloseSession || busy} onPress={() => void closeSession()} style={[styles.primaryButton, (!canCloseSession || busy) && styles.disabled]}><Text style={styles.primaryButtonText}>{busy ? 'Closing…' : 'Close cash session'}</Text></Pressable>
              </View>
            ) : (
              <View style={styles.sessionCard}>
                <Text style={styles.sectionTitle}>Open a cash session</Text>
                <Text style={styles.muted}>Track opening cash, cash sales, and drawer variance for this branch.</Text>
                {branchName === '__ALL__' ? <Text style={styles.inlineError}>A branch is required to open a cash session.</Text> : null}
                <Text style={styles.fieldLabel}>Opening cash</Text>
                <TextInput value={openingCash} onChangeText={setOpeningCash} keyboardType="decimal-pad" placeholder="Cash in drawer" style={styles.input} />
                {!canOpenSession && <Text style={styles.muted}>You can view this report but do not have permission to open a cash session.</Text>}
                <Pressable disabled={!canOpenSession || busy || branchName === '__ALL__' || !branches.includes(branchName)} onPress={() => void openSession()} style={[styles.primaryButton, (!canOpenSession || busy || branchName === '__ALL__' || !branches.includes(branchName)) && styles.disabled]}><Text style={styles.primaryButtonText}>{busy ? 'Opening…' : 'Open cash session'}</Text></Pressable>
              </View>
            )}
            <View style={styles.salesCard}>
              <Text style={styles.sectionTitle}>Sales by payment method</Text>
              {Object.entries(sales.reduce<Record<string, { count: number; total: number }>>((result, sale) => {
                const method = sale.payment_method || 'Unspecified';
                result[method] ??= { count: 0, total: 0 };
                result[method].count += 1;
                result[method].total += Number(sale.total_amount || 0);
                return result;
              }, {})).map(([method, total]) => (
                <View key={method} style={styles.cashRow}><Text style={styles.label}>{method} · {total.count} sale{total.count === 1 ? '' : 's'}</Text><Text style={styles.value}>{formatAmount(total.total)}</Text></View>
              ))}
              {sales.length === 0 && <Text style={styles.muted}>No paid sales for this date.</Text>}
            </View>
            <View style={styles.salesCard}>
              <Text style={styles.sectionTitle}>Sales by staff</Text>
              {staffSummary.map(([staffId, totals]) => (
                <View key={staffId} style={styles.cashRow}>
                  <Text style={styles.label}>{staffId === 'unknown' ? 'Staff not recorded' : `Staff ${staffId.slice(0, 8)} · ${totals.count} sale${totals.count === 1 ? '' : 's'}`}</Text>
                  <Text style={styles.value}>{formatAmount(totals.total)}</Text>
                </View>
              ))}
              {sales.length === 0 && <Text style={styles.muted}>No paid sales for this date.</Text>}
            </View>
            <View style={styles.salesCard}>
              <Text style={styles.sectionTitle}>Cash sessions</Text>
              {sessionRows.map((row) => (
                <View key={row.id} style={styles.sessionReport}>
                  <View style={styles.sessionReportHeader}>
                    <Text style={styles.label}>{row.branch_name} · Staff {row.user_id.slice(0, 8)}</Text>
                    <Text style={row.status === 'CLOSED' ? styles.closedStatus : styles.openStatus}>{row.status}</Text>
                  </View>
                  <Text style={styles.muted}>Opened {new Date(row.opened_at).toLocaleString()}{row.closed_at ? ` · Closed ${new Date(row.closed_at).toLocaleString()}` : ''}</Text>
                  <View style={styles.cashRow}><Text style={styles.label}>Opening cash</Text><Text style={styles.value}>{formatAmount(Number(row.opening_balance))}</Text></View>
                  {row.expected_cash !== null && <View style={styles.cashRow}><Text style={styles.label}>Expected cash</Text><Text style={styles.value}>{formatAmount(Number(row.expected_cash))}</Text></View>}
                  {row.closing_balance !== null && <View style={styles.cashRow}><Text style={styles.label}>Counted cash</Text><Text style={styles.value}>{formatAmount(Number(row.closing_balance))}</Text></View>}
                  {row.variance !== null && <View style={styles.cashRow}><Text style={styles.label}>Variance</Text><Text style={styles.value}>{formatAmount(Number(row.variance))}</Text></View>}
                  {row.notes ? <Text style={styles.muted}>Notes: {row.notes}</Text> : null}
                </View>
              ))}
              {sessionRows.length === 0 && <Text style={styles.muted}>No cash sessions were opened or closed on this date.</Text>}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return <View style={styles.summaryCard}><Text style={styles.summaryLabel}>{label}</Text><Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  headerCopy: { flex: 1 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  refresh: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  dateCard: { padding: 14, gap: 9, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  branchFilters: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  branchChip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  branchChipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  branchChipText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  branchChipTextActive: { color: colors.primaryForeground },
  sectionTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  input: { minHeight: 46, paddingHorizontal: 13, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background, color: colors.text, fontSize: 14 },
  inlineError: { color: colors.danger, fontSize: 11, marginTop: 4 },
  loading: { padding: 24, alignItems: 'center' },
  muted: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 4 },
  errorCard: { padding: 16, borderRadius: 16, backgroundColor: colors.dangerSoft, gap: 10 },
  errorText: { color: colors.danger, fontSize: 13, lineHeight: 19 },
  retry: { alignSelf: 'flex-start', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, backgroundColor: colors.card },
  retryText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  summaryCard: { width: '48%', minHeight: 76, justifyContent: 'center', padding: 12, borderRadius: 15, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  summaryLabel: { color: colors.muted, fontSize: 10, fontWeight: '500' },
  summaryValue: { color: colors.text, fontSize: 16, fontWeight: '700', marginTop: 5 },
  sessionCard: { padding: 15, borderRadius: 17, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, gap: 9 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 3 },
  openBadge: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, backgroundColor: colors.successSoft },
  openBadgeText: { color: colors.success, fontSize: 9, fontWeight: '700' },
  cashRow: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  label: { color: colors.muted, fontSize: 12 },
  value: { color: colors.text, fontSize: 12, fontWeight: '600' },
  expectedRow: { minHeight: 44, marginTop: 2 },
  expectedLabel: { color: colors.text, fontSize: 13, fontWeight: '700' },
  expectedValue: { color: colors.primaryForeground, fontSize: 15, fontWeight: '700' },
  fieldLabel: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 4 },
  notesInput: { minHeight: 78, paddingTop: 12, textAlignVertical: 'top' },
  primaryButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: colors.primary, marginTop: 5 },
  primaryButtonText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  secondaryButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primarySoft },
  secondaryButtonText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.55 },
  salesCard: { padding: 15, borderRadius: 17, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, gap: 4 },
  sessionReport: { gap: 3, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  sessionReportHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  closedStatus: { color: colors.success, fontSize: 10, fontWeight: '700' },
  openStatus: { color: colors.warning, fontSize: 10, fontWeight: '700' },
});
