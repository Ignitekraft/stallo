import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, View, useColorScheme } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { AppBackButton, AppIcon as Ionicons, type AppIconName } from '../src/AppIcon';
import { AppText as Text } from '../src/Typography';
import { useAuth } from '../src/auth';
import { friendlyErrorMessage } from '../src/errorHandling';
import { supabase } from '../src/supabase';
import { colors, useIconTileColors } from '../src/theme';
import { LoadingState } from '../src/LoadingState';
import { getNativeWorkspace } from '../src/workspace';
import { registerPushNotifications } from '../src/pushNotifications';

type Notification = {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  title: string;
  body: string | null;
  type: string;
  order_id: string | null;
  read: boolean;
  created_at: string;
};

type Filter = 'all' | 'unread';

function notificationIcon(type: string): AppIconName {
  switch (type) {
    case 'BOOKING': return 'calendar';
    case 'LOW_STOCK': return 'cube-outline';
    case 'WALLET': return 'wallet-outline';
    case 'ACCOUNT': return 'shield-checkmark';
    default: return 'receipt-outline';
  }
}

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export default function NotificationsScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [sendingTestPush, setSendingTestPush] = useState(false);
  const [sendingLocalTest, setSendingLocalTest] = useState(false);
  const [testPushToken, setTestPushToken] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadNotifications = useCallback(async (isRefresh = false) => {
    if (!user) {
      setNotifications([]);
      setLoading(false);
      return;
    }

    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setErrorMessage(null);

    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);

      const accountQuery = supabase
        .from('notifications')
        .select('id,organization_id,user_id,title,body,type,order_id,read,created_at')
        .is('organization_id', null)
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(100);
      const organizationQuery = workspace.organizationId
        ? supabase
          .from('notifications')
          .select('id,organization_id,user_id,title,body,type,order_id,read,created_at')
          .eq('organization_id', workspace.organizationId)
          .order('created_at', { ascending: false })
          .limit(100)
        : null;
      const [accountResult, organizationResult] = await Promise.all([
        accountQuery,
        organizationQuery,
      ]);
      if (accountResult.error) throw accountResult.error;
      if (organizationResult?.error) throw organizationResult.error;

      const merged = new Map<string, Notification>();
      for (const notification of [
        ...(accountResult.data ?? []),
        ...(organizationResult?.data ?? []),
      ] as Notification[]) {
        merged.set(notification.id, notification);
      }
      setNotifications([...merged.values()].sort(
        (left, right) => new Date(right.created_at).getTime() - new Date(left.created_at).getTime(),
      ));
    } catch (error) {
      console.error('Could not load notifications:', error);
      setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load your notifications. Pull down to try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useFocusEffect(useCallback(() => {
    void loadNotifications();
  }, [loadNotifications]));

  const visibleNotifications = useMemo(
    () => filter === 'unread' ? notifications.filter((notification) => !notification.read) : notifications,
    [filter, notifications],
  );
  const unreadCount = useMemo(
    () => notifications.reduce((count, notification) => count + Number(!notification.read), 0),
    [notifications],
  );

  const toggleRead = async (notification: Notification) => {
    setBusyId(notification.id);
    try {
      const { error } = await supabase
        .from('notifications')
        .update({ read: !notification.read })
        .eq('id', notification.id);
      if (error) throw error;
      setNotifications((current) => current.map((item) => (
        item.id === notification.id ? { ...item, read: !item.read } : item
      )));
    } catch (error) {
      console.error('Could not update notification read state:', error);
      Alert.alert('Could not update notification', friendlyErrorMessage(error, 'Please try again.'));
    } finally {
      setBusyId(null);
    }
  };

  const deleteNotification = async (notification: Notification) => {
    setBusyId(notification.id);
    try {
      const { error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', notification.id);
      if (error) throw error;
      setNotifications((current) => current.filter((item) => item.id !== notification.id));
    } catch (error) {
      console.error('Could not delete notification:', error);
      Alert.alert('Could not delete notification', friendlyErrorMessage(error, 'Please try again.'));
    } finally {
      setBusyId(null);
    }
  };

  const markAllRead = async () => {
    if (!user || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const updates = [];
      if (organizationId) {
        updates.push(
          supabase.from('notifications')
            .update({ read: true })
            .eq('organization_id', organizationId)
            .eq('read', false)
            .or(`user_id.is.null,user_id.eq.${user.id}`),
        );
      }
      updates.push(
        supabase.from('notifications')
          .update({ read: true })
          .is('organization_id', null)
          .eq('user_id', user.id)
          .eq('read', false),
      );
      const results = await Promise.all(updates);
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;
      setNotifications((current) => current.map((notification) => ({ ...notification, read: true })));
    } catch (error) {
      console.error('Could not mark all notifications as read:', error);
      Alert.alert('Could not update notifications', friendlyErrorMessage(error, 'Please try again.'));
    } finally {
      setMarkingAll(false);
    }
  };

  const sendTestPush = async () => {
    if (!user || sendingTestPush) return;
    setSendingTestPush(true);
    try {
      const token = await registerPushNotifications();
      if (!token) {
        Alert.alert('Notifications are disabled', 'Allow Stallo to send notifications in your device settings, then try again.');
        return;
      }
      setTestPushToken(token);

      const { error } = await supabase.from('notifications').insert({
        organization_id: null,
        user_id: user.id,
        title: 'Test push notification',
        body: 'This confirms Stallo can send you push notifications.',
        type: 'ACCOUNT',
      });
      if (error) throw error;

      Alert.alert('Test push queued', 'Check your notification tray. Delivery may take a few seconds.');
      void loadNotifications(true);
    } catch (error) {
      console.error('Could not send test push notification:', error);
      if (error instanceof Error && error.message.startsWith('Set EXPO_PUBLIC_EAS_PROJECT_ID')) {
        Alert.alert('EAS project ID required', 'Set EXPO_PUBLIC_EAS_PROJECT_ID in mobile/.env.local, then restart Expo.');
      } else {
        Alert.alert('Test push unavailable', friendlyErrorMessage(error, 'Check push notification setup and try again.'));
      }
    } finally {
      setSendingTestPush(false);
    }
  };

  const sendLocalTestNotification = async () => {
    if (sendingLocalTest) return;
    setSendingLocalTest(true);
    try {
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted && permission.canAskAgain) {
        permission = await Notifications.requestPermissionsAsync();
      }
      if (!permission.granted) {
        Alert.alert('Notifications are disabled', 'Enable notifications for Stallo in device settings, then try again.');
        return;
      }

      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Local test notification',
          body: 'Stallo notification display and tap handling are working.',
          data: { url: '/notifications' },
        },
        trigger: null,
      });
    } catch (error) {
      console.error('Could not schedule local test notification:', error);
      Alert.alert('Local test unavailable', friendlyErrorMessage(error, 'Could not schedule a local notification.'));
    } finally {
      setSendingLocalTest(false);
    }
  };

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton accessibilityLabel="Go back" onPress={() => router.back()} style={styles.backButton} iconSize={23} />
        <View style={styles.heading}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.subtitle}>
            {unreadCount ? `${unreadCount} unread` : 'You’re all caught up'}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Mark all notifications as read"
          disabled={unreadCount === 0 || markingAll}
          onPress={() => void markAllRead()}
          style={styles.markAllButton}
        >
          {markingAll
            ? <ActivityIndicator size="small" color={colors.primaryForeground} />
            : <Text style={[styles.markAllText, unreadCount === 0 && styles.disabledText]}>Read all</Text>}
        </Pressable>
      </View>

      <View style={styles.filters}>
        {(['all', 'unread'] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === value }}
            onPress={() => setFilter(value)}
            style={[styles.filterButton, filter === value && styles.filterButtonActive]}
          >
            <Text style={[styles.filterText, filter === value && styles.filterTextActive]}>
              {value === 'all' ? 'All' : `Unread${unreadCount ? ` (${unreadCount})` : ''}`}
            </Text>
          </Pressable>
        ))}
      </View>

      {__DEV__ && (
        <View style={styles.testPushSection}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send a remote test push notification"
            disabled={sendingTestPush}
            onPress={() => void sendTestPush()}
            style={styles.testPushButton}
          >
            {sendingTestPush
              ? <ActivityIndicator size="small" color={colors.onPrimary} />
              : <Text style={styles.testPushButtonText}>Send remote test push</Text>}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send a local test notification"
            disabled={sendingLocalTest}
            onPress={() => void sendLocalTestNotification()}
            style={styles.localTestButton}
          >
            {sendingLocalTest
              ? <ActivityIndicator size="small" color={colors.primaryForeground} />
              : <Text style={styles.localTestButtonText}>Send local test</Text>}
          </Pressable>
          <Text style={styles.testPushHint}>Remote delivery needs Apple push credentials. Local test checks notification display and tap handling.</Text>
          {!!testPushToken && <Text selectable style={styles.testPushToken}>Expo token: {testPushToken}</Text>}
        </View>
      )}

      {errorMessage ? (
        <View style={styles.errorState}>
          <Ionicons name="cloud-offline-outline" size={26} color={colors.danger} />
          <Text style={styles.errorTitle}>Notifications unavailable</Text>
          <Text style={styles.errorMessage}>{errorMessage}</Text>
          <Pressable style={styles.retryButton} onPress={() => void loadNotifications()}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={visibleNotifications}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadNotifications(true)}
              tintColor={colors.primaryForeground}
            />
          }
          ListEmptyComponent={loading
            ? <LoadingState label="Loading notifications" variant="list" itemType="workspace" count={5} />
            : (
              <View style={styles.emptyState}>
                <View style={[styles.emptyIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}>
                  <Ionicons name="notifications" size={25} color={iconTileColors.foreground(colors.primaryForeground)} />
                </View>
                <Text style={styles.emptyTitle}>
                  {filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
                </Text>
                <Text style={styles.emptyMessage}>
                  Order, booking, stock, wallet, and account updates will appear here.
                </Text>
              </View>
            )}
          renderItem={({ item }) => {
            const busy = busyId === item.id;
            return (
              <View style={[styles.notificationCard, !item.read && styles.notificationUnread, !isDark && styles.lightCardBorder]}>
                <View style={[styles.iconWrap, !isDark && styles.iconWrapTeal, { backgroundColor: iconTileColors.background(colors.card) }]}>
                  <Ionicons name={notificationIcon(item.type)} size={19} color={iconTileColors.foreground(colors.primaryForeground)} />
                </View>
                <View style={styles.notificationContent}>
                  <View style={styles.notificationTitleRow}>
                    <Text style={styles.notificationTitle}>{item.title}</Text>
                    {!item.read && <View style={styles.unreadDot} />}
                  </View>
                  {!!item.body && <Text style={styles.notificationBody}>{item.body}</Text>}
                  <Text style={styles.timestamp}>{timeLabel(item.created_at)}</Text>
                </View>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.read ? 'Mark as unread' : 'Mark as read'}
                    disabled={busy}
                    onPress={() => void toggleRead(item)}
                    style={styles.actionButton}
                  >
                    {busy
                      ? <ActivityIndicator size="small" color={colors.muted} />
                      : <Ionicons name={item.read ? 'time-outline' : 'checkmark-circle'} size={18} color={colors.primaryForeground} />}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Delete notification"
                    disabled={busy}
                    onPress={() => void deleteNotification(item)}
                    style={styles.actionButton}
                  >
                    <Ionicons name="trash-outline" size={18} color={colors.danger} />
                  </Pressable>
                </View>
              </View>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 68, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  heading: { flex: 1, marginLeft: 5 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 2 },
  markAllButton: { minWidth: 60, minHeight: 40, alignItems: 'flex-end', justifyContent: 'center' },
  markAllText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
  disabledText: { color: colors.muted },
  filters: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  testPushSection: { paddingHorizontal: 16, paddingBottom: 12, gap: 6 },
  testPushButton: { minHeight: 38, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 11, backgroundColor: colors.primary },
  testPushButtonText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700' },
  localTestButton: { minHeight: 36, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 11, backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.primaryBorder },
  localTestButtonText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  testPushHint: { color: colors.muted, fontSize: 10 },
  testPushToken: { color: colors.secondaryText, fontSize: 10, lineHeight: 14 },
  filterButton: { minWidth: 72, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  filterButtonActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  filterText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  filterTextActive: { color: colors.primaryForeground },
  listContent: { flexGrow: 1, paddingHorizontal: 14, paddingBottom: 24, gap: 9 },
  notificationCard: { minHeight: 90, flexDirection: 'row', alignItems: 'flex-start', padding: 13, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, gap: 10 },
  notificationUnread: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  lightCardBorder: { borderColor: 'rgba(0, 0, 0, 0.072)' },
  iconWrap: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  iconWrapTeal: { backgroundColor: colors.primarySoft },
  notificationContent: { flex: 1, minWidth: 0, paddingTop: 1 },
  notificationTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  notificationTitle: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '700' },
  unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary, borderWidth: 1, borderColor: colors.primaryBorder },
  notificationBody: { color: colors.secondaryText, fontSize: 12, lineHeight: 17, marginTop: 4 },
  timestamp: { color: colors.muted, fontSize: 10, marginTop: 7 },
  actions: { alignItems: 'center', marginLeft: 1 },
  actionButton: { width: 30, height: 32, alignItems: 'center', justifyContent: 'center' },
  emptyState: { flex: 1, minHeight: 300, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 },
  emptyIcon: { width: 56, height: 56, borderRadius: 18, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '700', marginTop: 14 },
  emptyMessage: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 6 },
  errorState: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  errorTitle: { color: colors.text, fontSize: 16, fontWeight: '700', marginTop: 12 },
  errorMessage: { color: colors.muted, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 6 },
  retryButton: { height: 40, paddingHorizontal: 18, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  retryText: { color: colors.onPrimary, fontSize: 13, fontWeight: '600' },
});
