import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';

type Employee = {
  id: string;
  organization_member_id: string | null;
  employee_number: string;
  first_name: string;
  last_name: string;
  work_email: string | null;
  department: string | null;
  job_title: string | null;
  branch_name: string;
  employment_type: string;
  status: string;
  hire_date: string;
};
type Attendance = { id: string; employee_id: string; attendance_date: string; clock_in: string | null; clock_out: string | null; status: string };
type LeaveRequest = { id: string; employee_id: string; leave_type: string; start_date: string; end_date: string; reason: string | null; status: string };
type Compensation = { employee_id: string; base_salary: number; pension_enrolled: boolean; nhf_enrolled: boolean };
type PayrollRun = { id: string; period_start: string; period_end: string; pay_date: string | null; status: string; gross_total: number; employee_deductions_total: number; employer_cost_total: number; net_total: number };
type PayrollItem = { payroll_run_id: string; employee_id: string; gross_pay: number; net_pay: number };
type Member = { id: string; user_id: string; display_name: string | null; invited_email: string | null };
type EmployeeDraft = { firstName: string; lastName: string; email: string; title: string; department: string; branch: string; type: string; hireDate: string; salary: string; status: string; memberId: string };

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const employeeTypes = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'TEMPORARY'];
const leaveTypes = ['ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'OTHER'];
const attendanceStatuses = ['PRESENT', 'LATE', 'REMOTE', 'ABSENT', 'LEAVE'];
const blankDraft = (branch = ''): EmployeeDraft => ({
  firstName: '', lastName: '', email: '', title: '', department: '', branch, type: 'FULL_TIME',
  hireDate: today(), salary: '0', status: 'ACTIVE', memberId: '',
});
const monthStart = () => `${today().slice(0, 7)}-01`;

export default function PeopleHRScreen() {
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [compensation, setCompensation] = useState<Compensation[]>([]);
  const [payrollRuns, setPayrollRuns] = useState<PayrollRun[]>([]);
  const [payrollItems, setPayrollItems] = useState<PayrollItem[]>([]);
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [ownEmployee, setOwnEmployee] = useState<Employee | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [employeeModal, setEmployeeModal] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [draft, setDraft] = useState<EmployeeDraft>(blankDraft());
  const [leaveModal, setLeaveModal] = useState(false);
  const [leaveEmployee, setLeaveEmployee] = useState('');
  const [leaveType, setLeaveType] = useState('ANNUAL');
  const [leaveStart, setLeaveStart] = useState('');
  const [leaveEnd, setLeaveEnd] = useState('');
  const [leaveReason, setLeaveReason] = useState('');
  const [attendanceModal, setAttendanceModal] = useState(false);
  const [attendanceEmployee, setAttendanceEmployee] = useState('');
  const [attendanceDate, setAttendanceDate] = useState(today());
  const [attendanceStatus, setAttendanceStatus] = useState('PRESENT');
  const [attendanceNote, setAttendanceNote] = useState('');
  const [payrollStart, setPayrollStart] = useState(monthStart());
  const [payrollEnd, setPayrollEnd] = useState(today());

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrency(workspace.currency || '₦');
      if (!workspace.organizationId) {
        setEmployees([]);
        setMembers([]);
        setCompensation([]);
        setAttendance([]);
        setLeaveRequests([]);
        setBranches([]);
        setOwnEmployee(null);
        setCanManage(false);
        return;
      }
      const editPermission = await hasNativePermission(user.id, workspace.organizationId, 'people_hr', 'edit');
      const manager = workspace.role === 'owner' || workspace.role === 'manager';
      const managerAccess = manager && editPermission;
      setCanManage(managerAccess);
      const since = new Date();
      since.setDate(since.getDate() - 13);
      const startDate = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, '0')}-${String(since.getDate()).padStart(2, '0')}`;
      const requests = [
        supabase.from('hr_employees').select('id,organization_member_id,employee_number,first_name,last_name,work_email,department,job_title,branch_name,employment_type,status,hire_date').eq('organization_id', workspace.organizationId).order('first_name'),
        supabase.from('organization_members').select('id,user_id,display_name,invited_email').eq('organization_id', workspace.organizationId),
        supabase.from('hr_attendance').select('id,employee_id,attendance_date,clock_in,clock_out,status').eq('organization_id', workspace.organizationId).gte('attendance_date', startDate).order('attendance_date', { ascending: false }),
        supabase.from('hr_leave_requests').select('id,employee_id,leave_type,start_date,end_date,reason,status').eq('organization_id', workspace.organizationId).order('created_at', { ascending: false }).limit(100),
        supabase.from('branches').select('name').eq('organization_id', workspace.organizationId).order('name'),
      ];
      const [employeeResult, memberResult, attendanceResult, leaveResult, branchResult] = await Promise.all(requests);
      if (employeeResult.error) throw employeeResult.error;
      if (memberResult.error) throw memberResult.error;
      if (attendanceResult.error) throw attendanceResult.error;
      if (leaveResult.error) throw leaveResult.error;
      if (branchResult.error) throw branchResult.error;
      const loadedEmployees = (employeeResult.data ?? []) as Employee[];
      const loadedMembers = (memberResult.data ?? []) as Member[];
      setEmployees(loadedEmployees);
      setMembers(loadedMembers);
      setAttendance((attendanceResult.data ?? []) as Attendance[]);
      setLeaveRequests((leaveResult.data ?? []) as LeaveRequest[]);
      setBranches(((branchResult.data ?? []) as Array<{ name: string }>).map((branch) => branch.name));
      const self = loadedEmployees.find((employee) => loadedMembers.some((member) => member.id === employee.organization_member_id && member.user_id === user.id)) ?? null;
      setOwnEmployee(self);
      if (managerAccess) {
        const [compensationResult, payrollResult] = await Promise.all([
          supabase.from('hr_compensation').select('employee_id,base_salary,pension_enrolled,nhf_enrolled').eq('organization_id', workspace.organizationId),
          supabase.from('hr_payroll_runs').select('id,period_start,period_end,pay_date,status,gross_total,employee_deductions_total,employer_cost_total,net_total').eq('organization_id', workspace.organizationId).order('period_start', { ascending: false }).limit(12),
        ]);
        if (compensationResult.error) throw compensationResult.error;
        if (payrollResult.error) throw payrollResult.error;
        setCompensation((compensationResult.data ?? []) as Compensation[]);
        const loadedRuns = (payrollResult.data ?? []) as PayrollRun[];
        setPayrollRuns(loadedRuns);
        if (loadedRuns.length) {
          const { data, error } = await supabase.from('hr_payroll_items')
            .select('payroll_run_id,employee_id,gross_pay,net_pay')
            .eq('organization_id', workspace.organizationId)
            .in('payroll_run_id', loadedRuns.map((run) => run.id));
          if (error) throw error;
          setPayrollItems((data ?? []) as PayrollItem[]);
        } else {
          setPayrollItems([]);
        }
      } else {
        setCompensation([]);
        setPayrollRuns([]);
        setPayrollItems([]);
      }
    } catch (error) {
      console.error('Could not load people workspace:', error);
      Alert.alert('Could not load people', friendlyErrorMessage(error, 'We couldn’t load employee records. Pull down to retry.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const employeeById = useMemo(() => new Map(employees.map((employee) => [employee.id, employee])), [employees]);
  const filteredEmployees = useMemo(() => {
    const term = query.trim().toLowerCase();
    return employees.filter((employee) => !term || `${employee.first_name} ${employee.last_name} ${employee.employee_number} ${employee.work_email ?? ''} ${employee.job_title ?? ''}`.toLowerCase().includes(term));
  }, [employees, query]);
  const pendingLeave = leaveRequests.filter((leave) => leave.status === 'PENDING');
  const presentToday = attendance.filter((entry) => entry.attendance_date === today() && ['PRESENT', 'LATE', 'REMOTE'].includes(entry.status)).length;
  const employeeAttendance = ownEmployee ? attendance.find((entry) => entry.employee_id === ownEmployee.id && entry.attendance_date === today()) : null;
  const money = (amount: number) => `${currency}${Number(amount || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const openNewEmployee = () => {
    setEditing(null);
    setDraft(blankDraft(branches[0] ?? 'Main'));
    setEmployeeModal(true);
  };
  const openEditEmployee = (employee: Employee) => {
    const pay = compensation.find((entry) => entry.employee_id === employee.id);
    setEditing(employee);
    setDraft({
      firstName: employee.first_name, lastName: employee.last_name, email: employee.work_email ?? '',
      title: employee.job_title ?? '', department: employee.department ?? '', branch: employee.branch_name,
      type: employee.employment_type, hireDate: employee.hire_date, salary: String(pay?.base_salary ?? 0),
      status: employee.status, memberId: employee.organization_member_id ?? '',
    });
    setEmployeeModal(true);
  };

  const saveEmployee = async () => {
    if (!organizationId || !canManage) return;
    const salary = Number(draft.salary);
    if (!draft.firstName.trim() || !draft.lastName.trim() || !draft.branch.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.hireDate)) {
      Alert.alert('Check employee details', 'First name, last name, branch, and a valid hire date are required.');
      return;
    }
    if (!Number.isFinite(salary) || salary < 0 || Math.round(salary * 100) !== salary * 100) {
      Alert.alert('Check gross pay', 'Enter a non-negative salary with up to two decimal places.');
      return;
    }
    setBusy(true);
    try {
      if (editing) {
        const { error } = await supabase.from('hr_employees').update({
          first_name: draft.firstName.trim(), last_name: draft.lastName.trim(),
          work_email: draft.email.trim() || null, department: draft.department.trim() || null,
          job_title: draft.title.trim() || null, branch_name: draft.branch.trim(),
          employment_type: draft.type, status: draft.status, hire_date: draft.hireDate,
          organization_member_id: draft.memberId || null,
        }).eq('organization_id', organizationId).eq('id', editing.id);
        if (error) throw error;
        const { error: payError } = await supabase.from('hr_compensation').upsert({
          employee_id: editing.id, organization_id: organizationId, base_salary: salary, updated_by: user?.id,
        });
        if (payError) throw payError;
      } else {
        const { error } = await supabase.rpc('create_hr_employee', {
          _employee_number: `EMP-${Date.now().toString().slice(-8)}`,
          _first_name: draft.firstName.trim(), _last_name: draft.lastName.trim(),
          _work_email: draft.email.trim(), _phone: '', _department: draft.department.trim(),
          _job_title: draft.title.trim(), _branch_name: draft.branch.trim(),
          _employment_type: draft.type, _hire_date: draft.hireDate,
          _organization_member_id: draft.memberId || null, _base_salary: salary,
        });
        if (error) throw error;
      }
      setEmployeeModal(false);
      await load();
    } catch (error) {
      console.error('Could not save employee:', error);
      Alert.alert('Could not save employee', friendlyErrorMessage(error, 'The employee record could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const recordClock = async (action: 'CLOCK_IN' | 'CLOCK_OUT') => {
    if (!ownEmployee) {
      Alert.alert('Employee record required', 'Ask a workspace manager to link your account to an employee record.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('record_hr_clock', { _employee_id: ownEmployee.id, _action: action });
      if (error) throw error;
      await load();
      Alert.alert(action === 'CLOCK_IN' ? 'Clocked in' : 'Clocked out', 'Your attendance record was updated.');
    } catch (error) {
      console.error('Could not record attendance:', error);
      Alert.alert('Could not record attendance', friendlyErrorMessage(error, 'Your attendance could not be updated.'));
    } finally {
      setBusy(false);
    }
  };

  const submitLeave = async () => {
    const employeeId = canManage ? leaveEmployee : ownEmployee?.id;
    if (!organizationId || !employeeId || !leaveStart || !leaveEnd || leaveEnd < leaveStart) {
      Alert.alert('Check leave request', 'Choose an employee and valid start and end dates.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from('hr_leave_requests').insert({
        organization_id: organizationId, employee_id: employeeId, leave_type: leaveType,
        start_date: leaveStart, end_date: leaveEnd, reason: leaveReason.trim() || null,
      });
      if (error) throw error;
      setLeaveModal(false);
      setLeaveStart('');
      setLeaveEnd('');
      setLeaveReason('');
      await load();
    } catch (error) {
      console.error('Could not submit leave request:', error);
      Alert.alert('Could not submit leave', friendlyErrorMessage(error, 'The leave request could not be submitted.'));
    } finally {
      setBusy(false);
    }
  };

  const reviewLeave = async (leave: LeaveRequest, status: 'APPROVED' | 'DECLINED') => {
    if (!canManage) return;
    setBusy(true);
    try {
      const { error } = await supabase.from('hr_leave_requests').update({
        status, reviewed_by: user?.id, reviewed_at: new Date().toISOString(),
      }).eq('id', leave.id).eq('status', 'PENDING');
      if (error) throw error;
      await load();
    } catch (error) {
      console.error('Could not review leave request:', error);
      Alert.alert('Could not update leave', friendlyErrorMessage(error, 'The leave request could not be updated.'));
    } finally {
      setBusy(false);
    }
  };

  const saveAttendance = async () => {
    if (!organizationId || !attendanceEmployee || !/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate) || attendanceDate > today()) {
      Alert.alert('Check attendance details', 'Choose an employee and a valid date that is not in the future.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.from('hr_attendance').upsert({
        organization_id: organizationId, employee_id: attendanceEmployee,
        attendance_date: attendanceDate, status: attendanceStatus,
        notes: attendanceNote.trim() || null, recorded_by: user?.id,
      }, { onConflict: 'organization_id,employee_id,attendance_date' });
      if (error) throw error;
      setAttendanceModal(false);
      setAttendanceNote('');
      await load();
    } catch (error) {
      console.error('Could not save attendance:', error);
      Alert.alert('Could not save attendance', friendlyErrorMessage(error, 'The attendance record could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const createPayrollDraft = async () => {
    if (!organizationId || !canManage || busy) return;
    const isDate = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const [year, month, day] = value.split('-').map(Number);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
    };
    if (!isDate(payrollStart) || !isDate(payrollEnd) || payrollStart > payrollEnd) {
      Alert.alert('Check payroll period', 'Enter valid dates and make sure the end date is not before the start date.');
      return;
    }
    const activeEmployees = employees.filter((employee) => employee.status === 'ACTIVE');
    const eligible = activeEmployees.flatMap((employee) => {
      const salary = Number(compensation.find((item) => item.employee_id === employee.id)?.base_salary ?? 0);
      return Number.isFinite(salary) && salary > 0
        ? [{ employee, grossCents: Math.round(salary * 100) }]
        : [];
    });
    if (!eligible.length) {
      Alert.alert('Gross pay required', 'Add gross base pay for at least one active employee before preparing a draft.');
      return;
    }

    const grossCents = eligible.reduce((total, item) => total + item.grossCents, 0);
    setBusy(true);
    try {
      const { data: run, error: runError } = await supabase.from('hr_payroll_runs').insert({
        organization_id: organizationId,
        period_start: payrollStart,
        period_end: payrollEnd,
        status: 'DRAFT',
        gross_total: grossCents / 100,
        employee_deductions_total: 0,
        employer_cost_total: 0,
        net_total: grossCents / 100,
      }).select('id,period_start,period_end,pay_date,status,gross_total,employee_deductions_total,employer_cost_total,net_total').single();
      if (runError) throw runError;
      if (!run) throw new Error('The payroll draft could not be created.');

      const { error: itemsError } = await supabase.from('hr_payroll_items').insert(eligible.map(({ employee, grossCents: employeeGrossCents }) => ({
        organization_id: organizationId,
        payroll_run_id: run.id,
        employee_id: employee.id,
        gross_pay: employeeGrossCents / 100,
        paye: 0,
        employee_pension: 0,
        nhf: 0,
        other_deductions: 0,
        employer_pension: 0,
        net_pay: employeeGrossCents / 100,
        calculation_details: { basis: 'Configured gross base pay only; statutory deductions are not inferred.' },
      })));
      if (itemsError) {
        const { error: cleanupError } = await supabase.from('hr_payroll_runs').delete()
          .eq('organization_id', organizationId).eq('id', run.id);
        if (cleanupError) {
          throw new Error(`Payroll draft items failed to save, and its incomplete draft could not be removed (draft ${run.id}): ${cleanupError.message}`);
        }
        throw itemsError;
      }

      setPayrollRuns((runs) => [run as PayrollRun, ...runs.filter((item) => item.id !== run.id)].slice(0, 12));
      setPayrollItems((items) => [
        ...items.filter((item) => item.payroll_run_id !== run.id),
        ...eligible.map(({ employee, grossCents: employeeGrossCents }) => ({
          payroll_run_id: run.id,
          employee_id: employee.id,
          gross_pay: employeeGrossCents / 100,
          net_pay: employeeGrossCents / 100,
        })),
      ]);
      const excludedCount = activeEmployees.length - eligible.length;
      Alert.alert(
        'Payroll draft prepared',
        `${eligible.length} employee(s) included. Gross pay: ${money(grossCents / 100)}. No statutory deductions or employer costs were inferred.${excludedCount ? ` ${excludedCount} active employee(s) without configured gross pay were excluded.` : ''}`,
      );
    } catch (error) {
      console.error('Could not prepare payroll draft:', error);
      Alert.alert('Could not prepare payroll draft', friendlyErrorMessage(error, 'The draft could not be prepared. Check the selected period and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
      >
        <Pressable onPress={() => router.back()} style={styles.back}><Ionicons name="chevron-back" size={20} color={colors.text} /><Text style={styles.backText}>More</Text></Pressable>
        <View style={styles.titleRow}><View style={styles.flex}><Text style={styles.title}>People & HR</Text><Text style={styles.subtitle}>Employee records, attendance, and leave management.</Text></View>{canManage && <Pressable onPress={openNewEmployee} style={styles.addButton}><Ionicons name="add" size={20} color={colors.onPrimary} /><Text style={styles.addText}>Add</Text></Pressable>}</View>
        <View style={styles.stats}>
          <Stat label="Employees" value={String(employees.length)} />
          <Stat label="Present today" value={String(presentToday)} />
          <Stat label="Pending leave" value={String(pendingLeave.length)} />
        </View>
        {ownEmployee && <View style={styles.clockCard}>
          <View style={styles.flex}><Text style={styles.sectionTitle}>Attendance today</Text><Text style={styles.muted}>{ownEmployee.first_name} {ownEmployee.last_name} · {employeeAttendance?.clock_in ? `In ${new Date(employeeAttendance.clock_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Not clocked in'}</Text></View>
          {!employeeAttendance?.clock_in
            ? <Pressable disabled={busy} onPress={() => void recordClock('CLOCK_IN')} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryText}>Clock in</Text></Pressable>
            : !employeeAttendance.clock_out
              ? <Pressable disabled={busy} onPress={() => void recordClock('CLOCK_OUT')} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryText}>Clock out</Text></Pressable>
              : <Text style={styles.muted}>Day complete</Text>}
        </View>}
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Employees</Text><TextInput value={query} onChangeText={setQuery} placeholder="Search employees" style={styles.search} /></View>
        {loading && employees.length === 0 ? <Text style={styles.muted}>Loading people records…</Text> : filteredEmployees.length === 0 ? <Text style={styles.empty}>No employee records found.</Text> : filteredEmployees.map((employee) => (
          <Pressable key={employee.id} onPress={() => canManage && openEditEmployee(employee)} style={styles.employeeCard}>
            <View style={styles.avatar}><Text style={styles.avatarText}>{employee.first_name[0]}{employee.last_name[0]}</Text></View>
            <View style={styles.flex}><Text style={styles.employeeName}>{employee.first_name} {employee.last_name}</Text><Text style={styles.muted}>{employee.job_title || employee.department || employee.employee_number} · {employee.branch_name}</Text></View>
            <Text style={[styles.status, employee.status !== 'ACTIVE' && styles.statusInactive]}>{employee.status.replace('_', ' ')}</Text>
          </Pressable>
        ))}
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Attendance · last 14 days</Text>{canManage && <Pressable onPress={() => { setAttendanceEmployee(employees[0]?.id ?? ''); setAttendanceDate(today()); setAttendanceModal(true); }} style={styles.smallButton}><Text style={styles.smallButtonText}>Record</Text></Pressable>}</View>
        {attendance.slice(0, 30).map((entry) => {
          const employee = employeeById.get(entry.employee_id);
          return <View key={entry.id} style={styles.simpleRow}><View style={styles.flex}><Text style={styles.rowTitle}>{employee ? `${employee.first_name} ${employee.last_name}` : 'Employee'}</Text><Text style={styles.muted}>{new Date(`${entry.attendance_date}T00:00:00`).toLocaleDateString()} · {entry.clock_in ? new Date(entry.clock_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'No clock-in'}</Text></View><Text style={styles.status}>{entry.status}</Text></View>;
        })}
        <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>Leave requests</Text><Pressable onPress={() => setLeaveModal(true)} style={styles.smallButton}><Text style={styles.smallButtonText}>Request leave</Text></Pressable></View>
        {leaveRequests.slice(0, 30).map((leave) => {
          const employee = employeeById.get(leave.employee_id);
          return <View key={leave.id} style={styles.leaveCard}>
            <View style={styles.flex}><Text style={styles.rowTitle}>{employee ? `${employee.first_name} ${employee.last_name}` : 'Leave request'} · {leave.leave_type.toLowerCase()}</Text><Text style={styles.muted}>{leave.start_date} – {leave.end_date}{leave.reason ? ` · ${leave.reason}` : ''}</Text></View>
            <Text style={styles.status}>{leave.status}</Text>
            {canManage && leave.status === 'PENDING' && <View style={styles.reviewActions}><Pressable disabled={busy} onPress={() => void reviewLeave(leave, 'APPROVED')} style={styles.approveButton}><Text style={styles.approveText}>Approve</Text></Pressable><Pressable disabled={busy} onPress={() => void reviewLeave(leave, 'DECLINED')} style={styles.declineButton}><Text style={styles.declineText}>Decline</Text></Pressable></View>}
          </View>;
        })}
        {canManage && (
          <View style={styles.payrollSection}>
            <View style={styles.sectionHeader}>
              <View style={styles.flex}>
                <Text style={styles.sectionTitle}>Payroll preparation</Text>
                <Text style={styles.muted}>Reviewable gross-pay drafts; nothing is posted to accounting or paid from this screen.</Text>
              </View>
              <Pressable disabled={busy} onPress={() => void createPayrollDraft()} style={[styles.smallButton, busy && styles.disabled]}>
                <Text style={styles.smallButtonText}>{busy ? 'Preparing…' : 'Prepare draft'}</Text>
              </Pressable>
            </View>
            <Field label="Period starts (YYYY-MM-DD)" value={payrollStart} onChangeText={setPayrollStart} />
            <Field label="Period ends (YYYY-MM-DD)" value={payrollEnd} onChangeText={setPayrollEnd} />
            <View style={styles.note}>
              <Text style={styles.noteText}>Drafts use configured gross base pay only. No PAYE, pension, NHF, net-pay deductions, employer costs, statutory filings, or payroll disbursements are inferred.</Text>
            </View>
            {payrollRuns.map((run) => (
              <View key={run.id} style={styles.payrollCard}>
                <View style={styles.payrollHead}>
                  <Text style={styles.rowTitle}>{run.period_start} – {run.period_end}</Text>
                  <Text style={styles.status}>{run.status}</Text>
                </View>
                <Text style={styles.muted}>{payrollItems.filter((item) => item.payroll_run_id === run.id).length} employee(s)</Text>
                <View style={styles.payrollTotals}>
                  <Text style={styles.payrollAmount}>Gross {money(Number(run.gross_total))}</Text>
                  <Text style={styles.muted}>Deductions {money(Number(run.employee_deductions_total))} · Employer costs {money(Number(run.employer_cost_total))}</Text>
                  <Text style={styles.muted}>Net {money(Number(run.net_total))}</Text>
                </View>
              </View>
            ))}
            {!payrollRuns.length && <Text style={styles.empty}>No payroll drafts yet. Add gross base pay to active employees, then prepare a period draft.</Text>}
          </View>
        )}
      </ScrollView>

      <Modal visible={employeeModal} transparent animationType="slide" onRequestClose={() => setEmployeeModal(false)}>
        <View style={styles.overlay}><ScrollView style={styles.modalScroll} contentContainerStyle={styles.modal}>
          <Text style={styles.modalTitle}>{editing ? 'Edit employee' : 'Add employee'}</Text>
          <Field label="First name" value={draft.firstName} onChangeText={(firstName) => setDraft((current) => ({ ...current, firstName }))} />
          <Field label="Last name" value={draft.lastName} onChangeText={(lastName) => setDraft((current) => ({ ...current, lastName }))} />
          <Field label="Work email" value={draft.email} onChangeText={(email) => setDraft((current) => ({ ...current, email }))} />
          <Field label="Job title" value={draft.title} onChangeText={(title) => setDraft((current) => ({ ...current, title }))} />
          <Field label="Department" value={draft.department} onChangeText={(department) => setDraft((current) => ({ ...current, department }))} />
          <Field label="Branch" value={draft.branch} onChangeText={(branch) => setDraft((current) => ({ ...current, branch }))} />
          <Field label="Hire date (YYYY-MM-DD)" value={draft.hireDate} onChangeText={(hireDate) => setDraft((current) => ({ ...current, hireDate }))} />
          <Field label="Gross base pay" value={draft.salary} onChangeText={(salary) => setDraft((current) => ({ ...current, salary }))} keyboardType="decimal-pad" />
          <Text style={styles.formLabel}>Employment type</Text><ChoiceRow values={employeeTypes} selected={draft.type} onSelect={(type) => setDraft((current) => ({ ...current, type }))} />
          <Text style={styles.formLabel}>Status</Text><ChoiceRow values={['ACTIVE', 'ON_LEAVE', 'INACTIVE']} selected={draft.status} onSelect={(status) => setDraft((current) => ({ ...current, status }))} />
          <Text style={styles.formLabel}>Link to team member</Text><ChoiceRow values={['', ...members.map((member) => member.id)]} labels={['Unlinked', ...members.map((member) => member.display_name || member.invited_email || 'Team member')]} selected={draft.memberId} onSelect={(memberId) => setDraft((current) => ({ ...current, memberId }))} />
          <View style={styles.modalActions}><Pressable onPress={() => setEmployeeModal(false)} style={styles.cancelButton}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable disabled={busy} onPress={() => void saveEmployee()} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Saving…' : 'Save employee'}</Text></Pressable></View>
        </ScrollView></View>
      </Modal>

      <Modal visible={leaveModal} transparent animationType="slide" onRequestClose={() => setLeaveModal(false)}>
        <View style={styles.overlay}><View style={styles.modal}>
          <Text style={styles.modalTitle}>Request leave</Text>
          {canManage && <><Text style={styles.formLabel}>Employee</Text><ChoiceRow values={employees.map((employee) => employee.id)} labels={employees.map((employee) => `${employee.first_name} ${employee.last_name}`)} selected={leaveEmployee} onSelect={setLeaveEmployee} /></>}
          <Text style={styles.formLabel}>Leave type</Text><ChoiceRow values={leaveTypes} selected={leaveType} onSelect={setLeaveType} />
          <Field label="Start date (YYYY-MM-DD)" value={leaveStart} onChangeText={setLeaveStart} />
          <Field label="End date (YYYY-MM-DD)" value={leaveEnd} onChangeText={setLeaveEnd} />
          <Field label="Reason" value={leaveReason} onChangeText={setLeaveReason} />
          <View style={styles.modalActions}><Pressable onPress={() => setLeaveModal(false)} style={styles.cancelButton}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable disabled={busy} onPress={() => void submitLeave()} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryText}>Submit request</Text></Pressable></View>
        </View></View>
      </Modal>

      <Modal visible={attendanceModal} transparent animationType="slide" onRequestClose={() => setAttendanceModal(false)}>
        <View style={styles.overlay}><View style={styles.modal}>
          <Text style={styles.modalTitle}>Record attendance</Text>
          <Text style={styles.formLabel}>Employee</Text><ChoiceRow values={employees.map((employee) => employee.id)} labels={employees.map((employee) => `${employee.first_name} ${employee.last_name}`)} selected={attendanceEmployee} onSelect={setAttendanceEmployee} />
          <Field label="Date (YYYY-MM-DD)" value={attendanceDate} onChangeText={setAttendanceDate} />
          <Text style={styles.formLabel}>Status</Text><ChoiceRow values={attendanceStatuses} selected={attendanceStatus} onSelect={setAttendanceStatus} />
          <Field label="Notes" value={attendanceNote} onChangeText={setAttendanceNote} />
          <View style={styles.modalActions}><Pressable onPress={() => setAttendanceModal(false)} style={styles.cancelButton}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable disabled={busy} onPress={() => void saveAttendance()} style={[styles.primaryButton, busy && styles.disabled]}><Text style={styles.primaryText}>Save attendance</Text></Pressable></View>
        </View></View>
      </Modal>
    </SafeAreaView>
  );
}

function Field({ label, value, onChangeText, keyboardType }: { label: string; value: string; onChangeText: (value: string) => void; keyboardType?: 'default' | 'decimal-pad' }) {
  return <View style={styles.field}><Text style={styles.formLabel}>{label}</Text><TextInput value={value} onChangeText={onChangeText} keyboardType={keyboardType} style={styles.input} /></View>;
}

function ChoiceRow({ values, selected, onSelect, labels = values }: { values: string[]; selected: string; onSelect: (value: string) => void; labels?: string[] }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choices}>{values.map((value, index) => <Pressable key={value || 'none'} onPress={() => onSelect(value)} style={[styles.choice, selected === value && styles.choiceSelected]}><Text style={[styles.choiceText, selected === value && styles.choiceTextSelected]}>{labels[index]}</Text></Pressable>)}</ScrollView>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, paddingBottom: 36, gap: 12 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 5 },
  backText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  title: { color: colors.text, fontSize: 25, fontWeight: '800' },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 4 },
  addButton: { backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  addText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  stats: { flexDirection: 'row', gap: 8, marginVertical: 8 },
  stat: { flex: 1, minHeight: 70, justifyContent: 'center', padding: 11, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  statValue: { color: colors.text, fontSize: 21, fontWeight: '800' },
  statLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  clockCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, borderRadius: 15, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  search: { width: '52%', minHeight: 38, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card, color: colors.text, paddingHorizontal: 10, fontSize: 12 },
  employeeCard: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 14, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  avatar: { width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  avatarText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '800' },
  employeeName: { color: colors.text, fontSize: 14, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 11, marginTop: 3 },
  status: { color: colors.primaryForeground, backgroundColor: colors.primarySoft, overflow: 'hidden', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 5, fontSize: 10, fontWeight: '700' },
  statusInactive: { color: colors.muted, backgroundColor: colors.backgroundSecondary },
  simpleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: 8 },
  rowTitle: { color: colors.text, fontSize: 13, fontWeight: '600' },
  smallButton: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.primarySoft },
  smallButtonText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  leaveCard: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 8 },
  payrollSection: { padding: 14, gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.card },
  payrollCard: { padding: 12, gap: 6, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.background },
  payrollHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  payrollTotals: { gap: 3, marginTop: 3 },
  payrollAmount: { color: colors.text, fontSize: 13, fontWeight: '700' },
  reviewActions: { flexDirection: 'row', gap: 8 },
  approveButton: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, backgroundColor: colors.successSoft },
  approveText: { color: colors.success, fontSize: 11, fontWeight: '700' },
  declineButton: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, backgroundColor: colors.dangerSoft },
  declineText: { color: colors.danger, fontSize: 11, fontWeight: '700' },
  empty: { color: colors.muted, fontSize: 12, padding: 16, textAlign: 'center' },
  note: { padding: 12, borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  noteText: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  primaryButton: { minHeight: 42, flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, paddingHorizontal: 12, backgroundColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: 0.55 },
  overlay: { flex: 1, justifyContent: 'center', padding: 18, backgroundColor: 'rgba(0,0,0,0.55)' },
  modalScroll: { maxHeight: '90%', backgroundColor: colors.card, borderRadius: 18 },
  modal: { maxHeight: '90%', padding: 18, gap: 10, backgroundColor: colors.card, borderRadius: 18 },
  modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800', marginBottom: 4 },
  field: { gap: 5 },
  formLabel: { color: colors.text, fontSize: 11, fontWeight: '700' },
  input: { minHeight: 42, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, color: colors.text, paddingHorizontal: 10, fontSize: 13 },
  choices: { gap: 6, paddingVertical: 2 },
  choice: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  choiceSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  choiceText: { color: colors.muted, fontSize: 10, fontWeight: '600' },
  choiceTextSelected: { color: colors.onPrimary },
  modalActions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  cancelButton: { minHeight: 42, flex: 1, justifyContent: 'center', alignItems: 'center', borderRadius: 11, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '700' },
});
