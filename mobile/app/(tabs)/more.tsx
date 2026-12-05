import React from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { useAuth } from '../../src/auth';
import { colors, useIconTileColors } from '../../src/theme';
import { getNativeWorkspace } from '../../src/workspace';
import { AppIcon } from '../../src/AppIcon';
import { AppText as Text } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';

const items = [
  { icon: 'cube', title: 'Catalog', description: 'Products and stock', route: '/(tabs)/products' },
  { icon: 'person-add', title: 'Customers', description: 'Accounts and balances', route: '/workspace/customers' },
  { icon: 'cube', title: 'Inventory', description: 'Current stock levels', route: '/workspace/inventory' },
  { icon: 'wallet', title: 'Receivables', description: 'Credit sales and payments', route: '/workspace/debtors' },
  { icon: 'today', title: 'End of day', description: 'Cash sessions and closeout', route: '/workspace/eod' },
  { icon: 'calculator', title: 'Accounting', description: 'Ledgers and transactions', route: '/workspace/accounting' },
  { icon: 'document-text', title: 'Import products', description: 'Upload a CSV catalogue', route: '/import-products' },
  { icon: 'checkmark-circle', title: 'Stock take', description: 'Reconcile physical counts', route: '/workspace/stock-take' },
  { icon: 'bar-chart', title: 'Profitability', description: 'Product margins and 30-day sales', route: '/workspace/profit' },
  { icon: 'construct', title: 'Services', description: 'Service catalog and pricing', route: '/workspace/services' },
  { icon: 'calendar', title: 'Bookings', description: 'Appointments', route: '/workspace/bookings' },
  { icon: 'construct', title: 'Jobs', description: 'Service delivery work queue', route: '/workspace/jobs' },
  { icon: 'document-text', title: 'Service invoices', description: 'Billing and payment follow-up', route: '/workspace/service-invoices' },
  { icon: 'wallet', title: 'Budgets', description: 'Budget envelopes', route: '/workspace/budgets' },
  { icon: 'analytics-outline', title: 'Dead stock', description: 'Slow-moving stock and tied-up capital', route: '/workspace/dead-stock' },
  { icon: 'document-text', title: 'Price history', description: 'Product price and cost changes', route: '/workspace/price-history' },
  { icon: 'document-text', title: 'Audit trail', description: 'Inventory movements and adjustments', route: '/workspace/audit' },
  { icon: 'bag-outline', title: 'Online store', description: 'Customize and publish your Stallo storefront', route: '/workspace/storefront' },
  { icon: 'construct', title: 'Website integration', description: 'Connect and sync your storefront', route: '/workspace/website-integration' },
  { icon: 'people', title: 'Team', description: 'Workspace access', route: '/workspace/team' },
  { icon: 'people-outline', title: 'People & HR', description: 'Employees, attendance, and leave', route: '/workspace/people-hr' },
  { icon: 'wallet', title: 'Subscription', description: 'Plans, limits, and billing', route: '/subscription' },
  { icon: 'settings', title: 'Settings', description: 'Business preferences', route: '/workspace/settings' },
] as const;

const socialIcons = [
  { name: 'logo-instagram', label: 'Instagram' },
  { name: 'logo-tiktok', label: 'TikTok' },
  { name: 'logo-facebook', label: 'Facebook' },
  { name: 'logo-linkedin', label: 'LinkedIn' },
] as const;

export default function MoreScreen() {
  const iconTileColors = useIconTileColors();
  const { user, signOut } = useAuth();
  const [workspaceName, setWorkspaceName] = React.useState('USER');
  const [logoUrl, setLogoUrl] = React.useState<string | null>(null);

  useFocusEffect(React.useCallback(() => {
    if (!user?.id) return;
    let active = true;
    void getNativeWorkspace(user.id)
      .then((workspace) => {
        if (!active) return;
        setWorkspaceName(workspace.organizationName);
        setLogoUrl(workspace.logoUrl);
      })
      .catch((error) => {
        console.warn('Unable to load workspace name for More screen.', error);
        if (active) {
          setWorkspaceName('USER');
          setLogoUrl(null);
        }
      });
    return () => { active = false; };
  }, [user?.id]));

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.profile}>
          <View style={[styles.avatar, logoUrl && styles.logoAvatar]}>
            {logoUrl
              ? <Image source={{ uri: logoUrl }} style={styles.avatarImage} resizeMode="cover" onError={() => setLogoUrl(null)} />
              : <Text style={styles.avatarText}>{(user?.email?.[0] ?? 'D').toUpperCase()}</Text>}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.profileName}>{workspaceName} workspace</Text>
            <Text style={styles.profileEmail}>{user?.email}</Text>
          </View>
        </View>
        <View style={styles.sectionHeading}><Text style={styles.sectionTitle}>Manage business</Text><Text style={styles.sectionMeta}>Tools and workspace controls</Text></View>
        {items.map((item) => (
          <Pressable key={item.title} style={styles.row} onPress={() => {
            if (item.title === 'Catalog') {
              router.push({ pathname: '/(tabs)/products', params: { returnTo: 'more' } });
              return;
            }
            if (item.title === 'Import products') {
              router.push('/import-products');
              return;
            }
            router.push(item.route);
          }}>
            <View style={[styles.rowIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><AppIcon name={item.icon} size={21} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{item.title}</Text>
              <Text style={styles.rowDescription}>{item.description}</Text>
            </View>
            <AppIcon name="chevron-forward" size={18} color={colors.muted} />
          </Pressable>
        ))}
        <View style={styles.footer}>
          <View style={styles.socialLinks} accessibilityLabel="Stallo social channels">
            <Text style={styles.socialLabel}>Follow us on</Text>
            {socialIcons.map((social, index) => (
              <View
                key={`${social.label}-${index}`}
                style={[styles.socialIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}
                accessible
                accessibilityLabel={social.label}
              >
                <Ionicons name={social.name} size={20} color={iconTileColors.foreground(colors.primaryForeground)} />
              </View>
            ))}
          </View>
          <Pressable style={styles.signOut} onPress={() => void signOut().catch((error: unknown) => {
            Alert.alert('Could not sign out', friendlyErrorMessage(error, 'We couldn’t sign you out. Please try again.'));
          })}>
            <AppIcon name="log-out-outline" size={19} color={colors.danger} />
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
          <Text style={styles.version}>v{Constants.expoConfig?.version ?? '1.0.0'}</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, gap: 10, paddingBottom: 40 },
  profile: { height: 86, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, flexDirection: 'row', alignItems: 'center', marginBottom: 4, shadowColor: colors.primary, shadowOpacity: 0.04, shadowRadius:12, shadowOffset:{width:0,height:5}, elevation:1 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  logoAvatar: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: colors.primary, overflow: 'hidden' },
  avatarImage: { width: '100%', height: '100%', borderRadius: 999 },
  avatarText: { color: colors.primaryForeground, fontSize: 18, fontWeight: '600' },
  profileName: { fontSize: 16, fontWeight: '600', color: colors.text },
  profileEmail: { fontSize: 12, color: colors.muted, marginTop: 4 },
  sectionHeading: { marginTop: 8, marginBottom: 2, paddingHorizontal: 2 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  sectionMeta: { fontSize: 12, color: colors.muted, marginTop: 3 },
  row: { minHeight: 72, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 12, flexDirection: 'row', alignItems: 'center' },
  rowIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowDescription: { fontSize: 12, color: colors.muted, marginTop: 4 },
  footer: { alignItems: 'center', marginTop: 12, gap: 12 },
  socialLinks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 6 },
  socialLabel: { color: colors.muted, fontSize: 12, fontWeight: '500' },
  socialIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.primarySoft },
  signOut: { width: '100%', height: 54, borderRadius: 14, backgroundColor: colors.dangerSoft, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  signOutText: { color: colors.danger, fontSize: 15, fontWeight: '600' },
  version: { color: colors.muted, fontSize: 11, opacity: 0.72 },
});
