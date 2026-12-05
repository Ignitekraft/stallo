import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Crypto from 'expo-crypto';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';
import { shareCsv } from './shareCsv';

type Service = { id: string; name: string; price: number; duration_minutes: number };
type Booking = {
  id: string;
  customer_name: string;
  scheduled_at: string;
  staff_name: string | null;
  status: string;
  source_channel: string | null;
  notes: string | null;
  duration_minutes: number | null;
  services: { name: string } | null;
};

const sourceChannels = ['PHYSICAL_OFFICE', 'ONLINE_BOOKING', 'WHATSAPP', 'FACEBOOK', 'INSTAGRAM', 'TIKTOK'];
const paymentMethods = ['CASH', 'CARD', 'TRANSFER', 'NQR', 'CREDIT'];
const statuses = ['booked', 'confirmed', 'completed', 'cancelled'];
type BookingScope = 'all' | 'today' | 'upcoming' | 'needs_attention';

const localDateKey = (value: Date) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
const isValidDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return parsed.getUTCFullYear() === Number(match[1]) &&
    parsed.getUTCMonth() === Number(match[2]) - 1 &&
    parsed.getUTCDate() === Number(match[3]);
};
const isValidTime = (value: string) => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return Boolean(match);
};

export default function BookingsScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<BookingScope>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canView, setCanView] = useState(false);
  const [canEditJobs, setCanEditJobs] = useState(false);
  const [formVisible, setFormVisible] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [scheduledNow, setScheduledNow] = useState(true);
  const [date, setDate] = useState(() => localDateKey(new Date()));
  const [time, setTime] = useState(new Date().toTimeString().slice(0, 5));
  const [sourceChannel, setSourceChannel] = useState('PHYSICAL_OFFICE');
  const [paymentMethod, setPaymentMethod] = useState('CASH');

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      if (!workspace.organizationId) {
        setBookings([]);
        setServices([]);
        return;
      }
      const [viewAllowed, createAllowed, editAllowed, editJobsAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'bookings', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'bookings', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'bookings', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'jobs', 'edit'),
      ]);
      setCanView(viewAllowed);
      setCanCreate(createAllowed);
      setCanEdit(editAllowed);
      setCanEditJobs(editJobsAllowed);
      const [serviceResult, bookingRows] = await Promise.all([
        supabase.from('services').select('id,name,price,duration_minutes')
          .eq('organization_id', workspace.organizationId).eq('active', true).order('name'),
        (async () => {
          if (!viewAllowed) return [];
          const rows: Booking[] = [];
          for (let offset = 0; ; offset += 1000) {
            const result = await supabase.from('bookings')
              .select('id,customer_name,scheduled_at,staff_name,status,source_channel,notes,duration_minutes,services(name)')
              .eq('organization_id', workspace.organizationId)
              .order('scheduled_at', { ascending: true })
              .range(offset, offset + 999);
            if (result.error) throw result.error;
            const page = (result.data ?? []).map((booking) => ({
              ...booking,
              services: Array.isArray(booking.services) ? booking.services[0] ?? null : booking.services ?? null,
            })) as Booking[];
            rows.push(...page);
            if (page.length < 1000) break;
          }
          return rows;
        })(),
      ]);
      if (serviceResult.error) throw serviceResult.error;
      setServices((serviceResult.data ?? []) as Service[]);
      setBookings(bookingRows);
    } catch (error) {
      console.error('Could not load bookings:', error);
      Alert.alert('Could not load bookings', friendlyErrorMessage(error, 'We couldn’t load bookings. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const today = localDateKey(new Date());
    const now = new Date().toISOString();
    return bookings.filter((booking) => {
      const matchesTerm = !term || `${booking.customer_name} ${booking.staff_name ?? ''} ${booking.services?.name ?? ''} ${booking.status}`.toLowerCase().includes(term);
      const bookingDay = localDateKey(new Date(booking.scheduled_at));
      const matchesScope = scope === 'all' ||
        (scope === 'today' && bookingDay === today) ||
        (scope === 'upcoming' && booking.scheduled_at >= now && !['completed', 'cancelled'].includes(booking.status)) ||
        (scope === 'needs_attention' && ['booked', 'confirmed'].includes(booking.status));
      return matchesTerm && matchesScope;
    });
  }, [bookings, query, scope]);

  const resetForm = () => {
    setCustomerName('');
    setCustomerEmail('');
    setServiceId('');
    setScheduledNow(true);
    setDate(localDateKey(new Date()));
    setTime(new Date().toTimeString().slice(0, 5));
    setSourceChannel('PHYSICAL_OFFICE');
    setPaymentMethod('CASH');
  };

  const createBooking = async () => {
    if (!organizationId || !user) return;
    if (!canCreate) {
      Alert.alert('Permission required', 'You don’t have permission to create bookings.');
      return;
    }
    const service = services.find((item) => item.id === serviceId);
    if (!customerName.trim() || !service) {
      Alert.alert('Complete the booking', 'Enter a customer name and select an active service.');
      return;
    }
    if (customerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
      Alert.alert('Check customer email', 'Enter a valid email address or leave it blank.');
      return;
    }
    if (!scheduledNow && (!isValidDate(date) || !isValidTime(time))) {
      Alert.alert('Invalid date or time', 'Enter a valid date in YYYY-MM-DD format and a time in 24-hour HH:MM format.');
      return;
    }
    const scheduledDate = scheduledNow ? new Date() : new Date(`${date}T${time}:00`);
    if (!Number.isFinite(scheduledDate.getTime())) {
      Alert.alert('Invalid date or time', 'Enter a valid booking date and time.');
      return;
    }
    const scheduledAt = scheduledDate.toISOString();
    const bookingId = Crypto.randomUUID();
    const invoiceId = Crypto.randomUUID();
    const jobId = Crypto.randomUUID();
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('sync_offline_service_booking', {
        _booking_id: bookingId,
        _invoice_id: invoiceId,
        _job_id: jobId,
        _organization_id: organizationId,
        _service_id: service.id,
        _customer_name: customerName.trim(),
        _customer_email: customerEmail.trim() || null,
        _scheduled_at: scheduledAt,
        _created_at: new Date().toISOString(),
        _expected_service_name: service.name,
        _expected_service_price: Number(service.price),
        _expected_duration_minutes: Number(service.duration_minutes),
        _source_channel: sourceChannel,
        _expected_payment_method: paymentMethod,
      });
      if (error) {
        if (error.code === 'PGRST202' && /sync_offline_service_booking/i.test(error.message)) {
          throw new Error('Booking creation is unavailable. Update the app database migrations and try again.');
        }
        throw error;
      }
      const result = data && typeof data === 'object' && !Array.isArray(data) ? data as { created?: boolean } : null;
      setFormVisible(false);
      resetForm();
      await load();
      Alert.alert(result?.created ? 'Booking created' : 'Booking already existed', 'The booking and its service invoice are available in your workspace.');
    } catch (error) {
      console.error('Could not create booking:', error);
      Alert.alert('Could not create booking', friendlyErrorMessage(error, 'The booking could not be saved. Check your connection and try again.'));
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (booking: Booking, status: string) => {
    if (!organizationId || !canEdit) return;
    setUpdatingId(booking.id);
    try {
      const { error } = await supabase.from('bookings')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', booking.id);
      if (error) throw error;
      let linkedJobUpdateFailed = false;
      if (status !== 'cancelled' && canEditJobs) {
        const { error: jobError } = await supabase.from('jobs')
          .update({ status, updated_at: new Date().toISOString() })
          .eq('organization_id', organizationId)
          .eq('booking_id', booking.id);
        if (jobError) {
          console.error('Booking status saved, but linked job status could not be updated:', jobError);
          linkedJobUpdateFailed = true;
        }
      }
      await load();
      if (linkedJobUpdateFailed) {
        Alert.alert('Booking updated', 'The linked job status could not be synchronized. Review the job in the workspace.');
      } else if (status === 'completed' && !canEditJobs) {
        Alert.alert('Booking completed', 'Update the related job separately if required.');
      }
    } catch (error) {
      console.error('Could not update booking status:', error);
      Alert.alert('Could not update booking', friendlyErrorMessage(error, 'The booking status could not be changed.'));
    } finally {
      setUpdatingId(null);
    }
  };

  const chooseStatus = (booking: Booking) => Alert.alert('Update booking status', booking.customer_name, [
    ...statuses.filter((status) => status !== booking.status).map((status) => ({
      text: status.replaceAll('_', ' '),
      onPress: () => void updateStatus(booking, status),
    })),
    { text: 'Cancel', style: 'cancel' },
  ]);
  const exportBookings = async () => {
    try {
      await shareCsv('stallo-bookings.csv', [
        ['Customer', 'Service', 'Scheduled at', 'Staff', 'Status', 'Source', 'Notes'],
        ...filtered.map((booking) => [
          booking.customer_name,
          booking.services?.name ?? '',
          booking.scheduled_at,
          booking.staff_name ?? '',
          booking.status,
          booking.source_channel ?? '',
          booking.notes ?? '',
        ]),
      ], 'Export bookings');
    } catch (error) {
      Alert.alert('Could not export bookings', friendlyErrorMessage(error, 'The bookings report could not be shared.'));
    }
  };
  const statusColor = (status: string) => status === 'completed' ? colors.success : status === 'cancelled' ? colors.danger : colors.primaryForeground;

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Bookings</Text><Text style={styles.subtitle}>Schedule services and track completion</Text></View>
        {canView && <Pressable accessibilityLabel="Export bookings" onPress={() => void exportBookings()} style={styles.export}><Ionicons name="download-outline" size={19} color={colors.primaryForeground} /></Pressable>}
        {canCreate && <Pressable onPress={() => { resetForm(); setFormVisible(true); }} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="add" size={23} color={iconTileColors.foreground(colors.onPrimary)} /></Pressable>}
      </View>
      <View style={styles.searchWrap}><Ionicons name="search" size={17} color={colors.muted} /><TextInput value={query} onChangeText={setQuery} placeholder="Search customer, service or status" style={styles.search} /></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scopeRow}>
        {([
          ['all', `All (${bookings.length})`],
          ['today', `Today (${bookings.filter((item) => localDateKey(new Date(item.scheduled_at)) === localDateKey(new Date())).length})`],
          ['upcoming', 'Upcoming'],
          ['needs_attention', 'Needs attention'],
        ] as [BookingScope, string][]).map(([key, label]) => (
          <Choice key={key} label={label} selected={scope === key} onPress={() => setScope(key)} />
        ))}
      </ScrollView>
      <View style={styles.summary}><Text style={styles.summaryText}>{filtered.length} booking{filtered.length === 1 ? '' : 's'} · {bookings.filter((item) => item.status !== 'completed' && item.status !== 'cancelled').length} open</Text></View>
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListEmptyComponent={loading ? <Text style={styles.empty}>Loading bookings…</Text> : !canView ? <Text style={styles.empty}>You need booking view permission to see the schedule.</Text> : <Text style={styles.empty}>{query || scope !== 'all' ? 'No matching bookings.' : 'No bookings yet. Add a service booking to get started.'}</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={[styles.bookingIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="calendar" size={19} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.customer}>{item.customer_name}</Text>
              <Text style={styles.meta}>{item.services?.name ?? 'Service'}{item.duration_minutes ? ` · ${item.duration_minutes} min` : ''}</Text>
              <Text style={styles.meta}>{new Date(item.scheduled_at).toLocaleString()} {item.staff_name ? `· ${item.staff_name}` : ''}</Text>
              {item.source_channel === 'ONLINE_BOOKING' && item.status === 'booked'
                ? <Text style={styles.source}>Online request · awaiting confirmation</Text>
                : item.source_channel && <Text style={styles.source}>{item.source_channel.replaceAll('_', ' ').toLowerCase()}</Text>}
              {item.notes && <Text style={styles.meta}>{item.notes}</Text>}
            </View>
            {canEdit ? (
              <Pressable disabled={updatingId === item.id} onPress={() => chooseStatus(item)} style={[styles.status, styles.statusBackground]}>
                <Text style={[styles.statusText, { color: statusColor(item.status) }]}>{updatingId === item.id ? 'Saving…' : item.status.replaceAll('_', ' ')}</Text>
              </Pressable>
            ) : <Text style={[styles.statusText, { color: statusColor(item.status) }]}>{item.status.replaceAll('_', ' ')}</Text>}
          </View>
        )}
      />

      <Modal visible={formVisible} transparent animationType="slide" onRequestClose={() => !saving && setFormVisible(false)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <View style={styles.modalHeader}><View style={{ flex: 1 }}><Text style={styles.modalTitle}>New booking</Text><Text style={styles.meta}>Create a service booking and its invoice.</Text></View><Pressable onPress={() => setFormVisible(false)}><Ionicons name="close" size={21} color={colors.muted} /></Pressable></View>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>Customer name</Text><TextInput value={customerName} onChangeText={setCustomerName} placeholder="Customer name" style={styles.input} />
            <Text style={styles.label}>Customer email (optional)</Text><TextInput value={customerEmail} onChangeText={setCustomerEmail} keyboardType="email-address" autoCapitalize="none" placeholder="customer@example.com" style={styles.input} />
            <Text style={styles.label}>Service</Text>
            {services.length ? services.map((service) => (
              <Pressable key={service.id} onPress={() => setServiceId(service.id)} style={[styles.serviceOption, serviceId === service.id && styles.serviceOptionActive]}>
                <View style={{ flex: 1 }}><Text style={styles.serviceName}>{service.name}</Text><Text style={styles.meta}>{service.duration_minutes} min · {Number(service.price).toLocaleString()}</Text></View>
                {serviceId === service.id && <Ionicons name="checkmark" size={18} color={colors.primaryForeground} />}
              </Pressable>
            )) : <Text style={styles.inlineNotice}>Add an active service before creating a booking.</Text>}
            <Text style={styles.label}>Schedule</Text>
            <View style={styles.choiceRow}>
              <Choice label="Now" selected={scheduledNow} onPress={() => setScheduledNow(true)} />
              <Choice label="Choose date/time" selected={!scheduledNow} onPress={() => setScheduledNow(false)} />
            </View>
            {!scheduledNow && <View style={styles.dateRow}><TextInput value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" autoCapitalize="none" style={[styles.input, { flex: 1 }]} /><TextInput value={time} onChangeText={setTime} placeholder="HH:MM" autoCapitalize="none" style={[styles.input, { flex: 1 }]} /></View>}
            <Text style={styles.label}>Booking source</Text><View style={styles.choiceRow}>{sourceChannels.map((source) => <Choice key={source} label={source.replaceAll('_', ' ')} selected={sourceChannel === source} onPress={() => setSourceChannel(source)} />)}</View>
            <Text style={styles.label}>Expected payment method</Text><View style={styles.choiceRow}>{paymentMethods.map((method) => <Choice key={method} label={method} selected={paymentMethod === method} onPress={() => setPaymentMethod(method)} />)}</View>
          </ScrollView>
          <View style={styles.modalActions}><Pressable onPress={() => setFormVisible(false)} style={styles.cancel}><Text style={styles.cancelText}>Cancel</Text></Pressable><Pressable disabled={saving || !services.length} onPress={() => void createBooking()} style={[styles.save, (saving || !services.length) && styles.disabled]}><Text style={styles.saveText}>{saving ? 'Creating…' : 'Create booking'}</Text></Pressable></View>
        </View></View>
      </Modal>
    </SafeAreaView>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable onPress={onPress} style={[styles.choice, selected && styles.choiceActive]}><Text style={[styles.choiceText, selected && styles.choiceTextActive]}>{label}</Text></Pressable>;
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
  search: { flex: 1, color: colors.text, fontSize: 13 },
  summary: { paddingHorizontal: 14, paddingBottom: 5 },
  summaryText: { color: colors.muted, fontSize: 11 },
  scopeRow: { gap: 6, paddingHorizontal: 12, paddingVertical: 3 },
  list: { padding: 12, gap: 8, paddingBottom: 35, flexGrow: 1 },
  card: { minHeight: 82, padding: 11, borderRadius: 15, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', gap: 9 },
  bookingIcon: { width: 37, height: 37, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  customer: { color: colors.text, fontSize: 13, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 10, marginTop: 3 },
  source: { color: colors.secondaryText, fontSize: 9, marginTop: 3, textTransform: 'capitalize' },
  status: { maxWidth: 86, minHeight: 31, borderRadius: 9, paddingHorizontal: 8, justifyContent: 'center' },
  statusBackground: { backgroundColor: colors.primarySoft },
  statusText: { fontSize: 10, fontWeight: '700', textTransform: 'capitalize' },
  empty: { padding: 32, color: colors.muted, textAlign: 'center', fontSize: 13 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modal: { maxHeight: '93%', padding: 17, paddingBottom: 24, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: colors.surfaceElevated },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10, gap: 10 },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  label: { color: colors.text, fontSize: 11, fontWeight: '600', marginTop: 10, marginBottom: 5 },
  input: { minHeight: 44, paddingHorizontal: 11, borderRadius: 11, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, color: colors.text, fontSize: 13 },
  serviceOption: { minHeight: 52, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', borderRadius: 11, borderWidth: 1, borderColor: colors.border, marginTop: 6 },
  serviceOptionActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  serviceName: { color: colors.text, fontSize: 12, fontWeight: '600' },
  inlineNotice: { color: colors.danger, fontSize: 11, paddingVertical: 8 },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { minHeight: 34, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  choiceActive: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  choiceText: { color: colors.muted, fontSize: 9, fontWeight: '600', textTransform: 'capitalize' },
  choiceTextActive: { color: colors.primaryForeground },
  dateRow: { flexDirection: 'row', gap: 8, marginTop: 7 },
  modalActions: { flexDirection: 'row', gap: 9, marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancel: { flex: 1, minHeight: 45, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '600' },
  save: { flex: 1.4, minHeight: 45, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primary },
  saveText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  disabled: { opacity: 0.5 },
});
