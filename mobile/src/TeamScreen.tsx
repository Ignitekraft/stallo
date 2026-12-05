import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';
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

type Member = {
  id: string;
  user_id: string;
  role: string;
  invited_email: string | null;
  display_name: string | null;
  created_at: string;
  permission_overrides: PermissionSet;
  access_profile_id: string | null;
  access_profile_permissions: PermissionSet | null;
};
type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve';
type PermissionSet = Record<string, Partial<Record<PermissionAction, boolean>>>;
type Invite = {
  id: string;
  email: string;
  role: string;
  token: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

const roles = [
  { value: 'cashier', label: 'Cashier' },
  { value: 'staff', label: 'Team member' },
  { value: 'sales_associate', label: 'Sales associate' },
  { value: 'supervisor', label: 'Supervisor' },
  { value: 'manager', label: 'Manager' },
  { value: 'operations_manager', label: 'Operations manager' },
  { value: 'inventory_manager', label: 'Inventory manager' },
  { value: 'accountant', label: 'Accountant' },
  { value: 'hr_manager', label: 'HR manager' },
  { value: 'auditor', label: 'Auditor' },
  { value: 'customer_support', label: 'Customer support' },
  { value: 'owner', label: 'Owner' },
] as const;
const permissionActions: PermissionAction[] = ['view', 'create', 'edit', 'delete', 'approve'];
const permissionAreas = [
  ['dashboard', 'Dashboard'], ['pos', 'Sales terminal'], ['products', 'Products & inventory'],
  ['orders', 'Orders'], ['customers', 'Customers'], ['receivables', 'Receivables'],
  ['end_of_day', 'End of day'], ['accounting', 'Accounting'], ['financials', 'Financial dashboard'],
  ['budgets', 'Budgets'], ['profitability', 'Profitability'], ['dead_stock', 'Dead stock'],
  ['stock_take', 'Stock take'], ['price_history', 'Price history'], ['smart_importer', 'Smart importer'],
  ['website_sync', 'Website sync'], ['people_hr', 'People & HR'], ['team_access', 'Team access'],
  ['pricing', 'Plans & billing'], ['audit_trail', 'Audit trail'], ['settings', 'Settings'],
  ['services', 'Services'], ['bookings', 'Bookings'], ['jobs', 'Jobs'],
  ['service_invoices', 'Service invoices'],
] as const;

function getRolePermission(role: string, area: string, action: PermissionAction) {
  if (role === 'owner' || role === 'manager') return true;
  if (role === 'cashier') {
    if (area === 'dashboard' && action === 'view') return true;
    if (area === 'pos' && ['view', 'create', 'edit', 'approve'].includes(action)) return true;
    if (area === 'products' && action === 'view') return true;
    if (area === 'customers' && ['view', 'create', 'edit'].includes(action)) return true;
    if (['bookings', 'jobs'].includes(area) && ['view', 'create', 'edit'].includes(action)) return true;
    if (area === 'service_invoices' && ['view', 'create', 'edit', 'approve'].includes(action)) return true;
    return area === 'people_hr' && action === 'view';
  }
  return role === 'staff' && area === 'people_hr' && action === 'view';
}

function resolveMemberPermissions(member: Member): PermissionSet {
  const resolved: PermissionSet = {};
  for (const [area] of permissionAreas) {
    resolved[area] = {};
    for (const action of permissionActions) {
      const override = member.permission_overrides?.[area]?.[action];
      const profilePermission = member.access_profile_permissions?.[area]?.[action];
      resolved[area]![action] = typeof override === 'boolean'
        ? override
        : member.access_profile_id
          ? profilePermission === true
          : getRolePermission(member.role, area, action);
    }
  }
  return resolved;
}

export default function TeamScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operatingId, setOperatingId] = useState<string | null>(null);
  const [canInvite, setCanInvite] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [canView, setCanView] = useState(false);
  const [inviteVisible, setInviteVisible] = useState(false);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<string>('cashier');
  const [roleTarget, setRoleTarget] = useState<Member | null>(null);
  const [displayTarget, setDisplayTarget] = useState<Member | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [permissionTarget, setPermissionTarget] = useState<Member | null>(null);
  const [permissionOverrides, setPermissionOverrides] = useState<PermissionSet>({});

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setIsOwner(workspace.role === 'owner');
      if (!workspace.organizationId) {
        setMembers([]);
        setInvites([]);
        setCanView(false);
        setCanInvite(false);
        setCanEdit(false);
        setCanDelete(false);
        return;
      }
      const [viewAllowed, inviteAllowed, editAllowed, deleteAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'team_access', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'team_access', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'team_access', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'team_access', 'delete'),
      ]);
      setCanView(viewAllowed);
      setCanInvite(inviteAllowed);
      setCanEdit(editAllowed);
      setCanDelete(deleteAllowed);
      if (!viewAllowed) {
        setMembers([]);
        setInvites([]);
        return;
      }
      const [memberResult, inviteResult] = await Promise.all([
        supabase.from('organization_members')
          .select('id,user_id,role,invited_email,display_name,created_at,permission_overrides,access_profile_id')
          .eq('organization_id', workspace.organizationId)
          .order('created_at'),
        supabase.from('organization_invites')
          .select('id,email,role,token,expires_at,accepted_at,revoked_at,created_at')
          .eq('organization_id', workspace.organizationId)
          .order('created_at', { ascending: false }),
      ]);
      if (memberResult.error) throw memberResult.error;
      if (inviteResult.error) throw inviteResult.error;
      const loadedMembers = (memberResult.data ?? []) as Array<Omit<Member, 'access_profile_permissions'>>;
      const profileIds = [...new Set(loadedMembers.map((member) => member.access_profile_id).filter((id): id is string => Boolean(id)))];
      let profilePermissions = new Map<string, PermissionSet>();
      if (profileIds.length) {
        const { data: profiles, error: profileError } = await supabase.from('organization_access_profiles')
          .select('id,permissions')
          .eq('organization_id', workspace.organizationId)
          .in('id', profileIds);
        if (profileError) throw profileError;
        profilePermissions = new Map((profiles ?? []).map((profile) => [profile.id, profile.permissions as PermissionSet]));
      }
      setMembers(loadedMembers.map((member) => ({
        ...member,
        access_profile_permissions: member.access_profile_id ? profilePermissions.get(member.access_profile_id) ?? null : null,
      })));
      setInvites((inviteResult.data ?? []) as Invite[]);
    } catch (error) {
      console.error('Could not load team access:', error);
      Alert.alert('Could not load team', friendlyErrorMessage(error, 'Team members and invitations could not be loaded.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id]);

  useEffect(() => { void load(); }, [load]);

  const filteredMembers = useMemo(() => {
    const term = query.trim().toLowerCase();
    return members.filter((member) => !term || `${member.display_name ?? ''} ${member.invited_email ?? ''} ${member.role}`.toLowerCase().includes(term));
  }, [members, query]);
  const pendingInvites = useMemo(() => invites.filter((invite) => !invite.accepted_at && !invite.revoked_at && new Date(invite.expires_at) > new Date()), [invites]);

  const sendInvite = async () => {
    if (!organizationId || !canInvite || !email.trim()) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      Alert.alert('Invalid email', 'Enter a valid email address for the invitation.');
      return;
    }
    if (inviteRole === 'owner' && !isOwner) {
      Alert.alert('Owner access required', 'Only an organization owner can invite another owner.');
      return;
    }
    setBusy(true);
    try {
      const { data, error } = await supabase.from('organization_invites')
        .insert({ organization_id: organizationId, email: normalizedEmail, role: inviteRole, access_profile_id: null })
        .select('id,email')
        .single();
      if (error) throw error;
      const { error: sendError } = await supabase.functions.invoke('send-team-invite', {
        body: { inviteId: data.id, action: 'send' },
      });
      setInviteVisible(false);
      setEmail('');
      setInviteRole('cashier');
      await load();
      if (sendError) {
        console.error('Invitation created but email could not be sent:', sendError);
        Alert.alert('Invitation created', 'The invite was saved, but its email could not be sent. Check your connection or resend it from Pending invitations.');
      } else {
        Alert.alert('Invitation sent', `An invitation was sent to ${data.email}.`);
      }
    } catch (error) {
      console.error('Could not create team invitation:', error);
      Alert.alert('Could not invite member', friendlyErrorMessage(error, 'The invitation could not be created.'));
    } finally {
      setBusy(false);
    }
  };

  const resendInvite = async (invite: Invite) => {
    setOperatingId(invite.id);
    try {
      const { error } = await supabase.functions.invoke('send-team-invite', { body: { inviteId: invite.id, action: 'resend' } });
      if (error) throw error;
      Alert.alert('Invite resent', `A new invitation email was sent to ${invite.email}.`);
    } catch (error) {
      console.error('Could not resend team invitation:', error);
      Alert.alert('Could not resend invite', friendlyErrorMessage(error, 'The invitation email could not be sent.'));
    } finally {
      setOperatingId(null);
    }
  };

  const revokeInvite = async (invite: Invite) => {
    if (!organizationId || !canEdit) return;
    setOperatingId(invite.id);
    try {
      const { error } = await supabase.from('organization_invites')
        .update({ revoked_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('id', invite.id);
      if (error) throw error;
      await load();
    } catch (error) {
      console.error('Could not revoke team invitation:', error);
      Alert.alert('Could not revoke invite', friendlyErrorMessage(error, 'The invitation could not be revoked.'));
    } finally {
      setOperatingId(null);
    }
  };

  const updateRole = async (member: Member, role: string) => {
    if (!organizationId || !canEdit || member.role === 'owner' || member.user_id === user?.id) return;
    setOperatingId(member.id);
    try {
      const { data, error } = await supabase.from('organization_members')
        .update({ role })
        .eq('organization_id', organizationId)
        .eq('id', member.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No member was updated. Check that you have permission to change this role.');
      setRoleTarget(null);
      await load();
    } catch (error) {
      console.error('Could not update team role:', error);
      Alert.alert('Could not update role', friendlyErrorMessage(error, 'The team member role could not be changed.'));
    } finally {
      setOperatingId(null);
    }
  };

  const updateDisplayName = async () => {
    if (!organizationId || !displayTarget) return;
    setOperatingId(displayTarget.id);
    try {
      const { data, error } = await supabase.from('organization_members')
        .update({ display_name: displayName.trim() || null })
        .eq('organization_id', organizationId)
        .eq('id', displayTarget.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('The display name was not updated.');
      setDisplayTarget(null);
      await load();
    } catch (error) {
      console.error('Could not update team member name:', error);
      Alert.alert('Could not update name', friendlyErrorMessage(error, 'The team member name could not be updated.'));
    } finally {
      setOperatingId(null);
    }
  };

  const openPermissions = (member: Member) => {
    if (member.access_profile_id && !member.access_profile_permissions) {
      Alert.alert('Access profile unavailable', 'This member’s assigned access profile could not be loaded, so their current permissions cannot be safely edited.');
      return;
    }
    setPermissionTarget(member);
    setPermissionOverrides(resolveMemberPermissions(member));
  };

  const setPermission = (area: string, action: PermissionAction, allowed: boolean) => {
    setPermissionOverrides((current) => ({
      ...current,
      [area]: { ...current[area], [action]: allowed },
    }));
  };

  const savePermissions = async () => {
    if (!organizationId || !permissionTarget || !canEdit) return;
    setOperatingId(permissionTarget.id);
    try {
      const { data, error } = await supabase.from('organization_members')
        .update({ permission_overrides: permissionOverrides })
        .eq('organization_id', organizationId)
        .eq('id', permissionTarget.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Workspace access was not updated. Check your team access permission.');
      setPermissionTarget(null);
      await load();
      Alert.alert('Access saved', 'The member’s workspace permissions were updated.');
    } catch (error) {
      console.error('Could not save member permissions:', error);
      Alert.alert('Could not save access', friendlyErrorMessage(error, 'The member’s workspace permissions could not be saved.'));
    } finally {
      setOperatingId(null);
    }
  };

  const removeMember = async (member: Member) => {
    if (!organizationId || !canDelete || member.user_id === user?.id || member.role === 'owner') return;
    setOperatingId(member.id);
    try {
      const { data, error } = await supabase.from('organization_members')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', member.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No team member was removed. Check your access and try again.');
      await load();
    } catch (error) {
      console.error('Could not remove team member:', error);
      Alert.alert('Could not remove member', friendlyErrorMessage(error, 'The team member could not be removed.'));
    } finally {
      setOperatingId(null);
    }
  };

  const confirmRevoke = (invite: Invite) => Alert.alert('Revoke invitation?', `The link sent to ${invite.email} will no longer work.`, [
    { text: 'Keep invite', style: 'cancel' },
    { text: 'Revoke', style: 'destructive', onPress: () => void revokeInvite(invite) },
  ]);
  const confirmRemove = (member: Member) => Alert.alert('Remove team member?', `${member.display_name || member.invited_email || 'This person'} will lose access to the workspace.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => void removeMember(member) },
  ]);

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <View style={{ flex: 1 }}><Text style={styles.title}>Team</Text><Text style={styles.subtitle}>People and workspace access</Text></View>
        {canInvite && <Pressable onPress={() => setInviteVisible(true)} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}><Ionicons name="person-add" size={19} color={iconTileColors.foreground(colors.onPrimary)} /></Pressable>}
      </View>
      <View style={styles.searchWrap}><Ionicons name="search" size={17} color={colors.muted} /><TextInput value={query} onChangeText={setQuery} placeholder="Search people by name, email or role" style={styles.search} /></View>
      <View style={styles.stats}>
        <Stat value={members.length} label="Members" />
        <Stat value={pendingInvites.length} label="Invites pending" />
        <Stat value={new Set(members.map((member) => member.role)).size} label="Roles in use" />
      </View>
      <FlatList
        data={filteredMembers}
        keyExtractor={(member) => member.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primary} />}
        ListHeaderComponent={pendingInvites.length ? <Text style={styles.groupTitle}>Pending invitations</Text> : null}
        ListEmptyComponent={loading ? <Text style={styles.empty}>Loading team…</Text> : !canView ? <Text style={styles.empty}>You need Team access view permission to see members and invitations.</Text> : <Text style={styles.empty}>{query ? 'No matching team members.' : 'No team members found.'}</Text>}
        ListFooterComponent={pendingInvites.length ? (
          <View style={styles.invites}>
            {pendingInvites.map((invite) => (
              <View key={invite.id} style={styles.inviteCard}>
                <View style={[styles.avatar, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="document-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
                <View style={{ flex: 1 }}><Text style={styles.memberName}>{invite.email}</Text><Text style={styles.meta}>{invite.role.replaceAll('_', ' ')} · expires {new Date(invite.expires_at).toLocaleDateString()}</Text></View>
                {canInvite && <Pressable disabled={operatingId === invite.id} onPress={() => void resendInvite(invite)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="refresh" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                {canEdit && <Pressable disabled={operatingId === invite.id} onPress={() => confirmRevoke(invite)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="close" size={17} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
              </View>
            ))}
          </View>
        ) : null}
        renderItem={({ item }) => {
          const own = item.user_id === user?.id;
          const canChange = canEdit && !own && item.role !== 'owner';
          return (
            <View style={styles.memberCard}>
              <View style={styles.avatar}><Text style={styles.avatarText}>{(item.display_name || item.invited_email || 'U').slice(0, 1).toUpperCase()}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.memberName}>{item.display_name || item.invited_email || 'Team member'}{own ? ' · You' : ''}</Text>
                <Text style={styles.meta}>{item.invited_email || item.user_id.slice(0, 8)} · joined {new Date(item.created_at).toLocaleDateString()}</Text>
                <View style={styles.roleBadge}><Text style={styles.roleText}>{item.role.replaceAll('_', ' ')}</Text></View>
              </View>
              <View style={styles.memberActions}>
                {(canEdit || own) && <Pressable onPress={() => { setDisplayTarget(item); setDisplayName(item.display_name ?? ''); }} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="create-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                {canChange && <Pressable onPress={() => setRoleTarget(item)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="settings" size={16} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                {canChange && <Pressable onPress={() => openPermissions(item)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="shield-checkmark" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
                {canDelete && !own && item.role !== 'owner' && <Pressable onPress={() => confirmRemove(item)} style={[styles.iconButton, { backgroundColor: iconTileColors.background(colors.backgroundSecondary) }]}><Ionicons name="trash-outline" size={17} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
              </View>
            </View>
          );
        }}
      />

      <Modal visible={inviteVisible} transparent animationType="slide" onRequestClose={() => !busy && setInviteVisible(false)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Invite team member" close={() => setInviteVisible(false)} />
          <Text style={styles.label}>Email</Text><TextInput value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder="staff@example.com" style={styles.input} />
          <Text style={styles.label}>Role</Text>
          <ScrollView style={styles.roleList}>
            {roles.filter((role) => role.value !== 'owner' || isOwner).map((role) => (
              <Pressable key={role.value} onPress={() => setInviteRole(role.value)} style={[styles.roleOption, inviteRole === role.value && styles.roleOptionActive]}>
                <Text style={[styles.roleOptionText, inviteRole === role.value && styles.roleOptionTextActive]}>{role.label}</Text>
                {inviteRole === role.value && <Ionicons name="checkmark" size={18} color={colors.primaryForeground} />}
              </Pressable>
            ))}
          </ScrollView>
          <Text style={styles.hint}>A role is a job title; workspace permissions are controlled separately.</Text>
          <Pressable disabled={busy || !email.trim()} onPress={() => void sendInvite()} style={[styles.primary, (busy || !email.trim()) && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Sending…' : 'Send invitation'}</Text></Pressable>
        </View></View>
      </Modal>

      <Modal visible={Boolean(roleTarget)} transparent animationType="slide" onRequestClose={() => setRoleTarget(null)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Change role" close={() => setRoleTarget(null)} />
          <Text style={styles.hint}>Changing a role does not change this member’s granular workspace permissions.</Text>
          <ScrollView style={styles.roleList}>
            {roles.filter((role) => role.value !== 'owner').map((role) => (
              <Pressable key={role.value} onPress={() => roleTarget && void updateRole(roleTarget, role.value)} style={[styles.roleOption, roleTarget?.role === role.value && styles.roleOptionActive]}>
                <Text style={[styles.roleOptionText, roleTarget?.role === role.value && styles.roleOptionTextActive]}>{role.label}</Text>
                {roleTarget?.role === role.value && <Ionicons name="checkmark" size={18} color={colors.primaryForeground} />}
              </Pressable>
            ))}
          </ScrollView>
        </View></View>
      </Modal>

      <Modal visible={Boolean(displayTarget)} transparent animationType="slide" onRequestClose={() => setDisplayTarget(null)}>
        <View style={styles.modalBackdrop}><View style={styles.modal}>
          <ModalHeader title="Display name" close={() => setDisplayTarget(null)} />
          <TextInput value={displayName} onChangeText={setDisplayName} placeholder="Name shown in the workspace" style={styles.input} />
          <Pressable disabled={operatingId === displayTarget?.id} onPress={() => void updateDisplayName()} style={styles.primary}><Text style={styles.primaryText}>{operatingId === displayTarget?.id ? 'Saving…' : 'Save name'}</Text></Pressable>
        </View></View>
      </Modal>

      <Modal visible={Boolean(permissionTarget)} transparent animationType="slide" onRequestClose={() => setPermissionTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.permissionsModal}>
            <ModalHeader title="Edit workspace access" close={() => setPermissionTarget(null)} />
            <Text style={styles.hint}>Choose what {permissionTarget?.display_name || permissionTarget?.invited_email || 'this member'} can do in each workspace area. Role labels do not grant access.</Text>
            <View style={styles.permissionHeading}>
              <Text style={styles.permissionAreaTitle}>Workspace area</Text>
              <Text style={styles.permissionActionHeading}>View · Add · Edit · Remove · Approve</Text>
            </View>
            <ScrollView style={styles.permissionList}>
              {permissionAreas.map(([area, label]) => (
                <View key={area} style={styles.permissionRow}>
                  <Text style={styles.permissionAreaTitle}>{label}</Text>
                  <View style={styles.permissionActions}>
                    {permissionActions.map((action) => (
                      <View key={action} style={styles.permissionAction}>
                        <Text style={styles.permissionActionLabel}>{action === 'create' ? 'Add' : action === 'delete' ? 'Del' : action === 'approve' ? 'OK' : action === 'view' ? 'View' : 'Edit'}</Text>
                        <Switch
                          value={permissionOverrides[area]?.[action] === true}
                          onValueChange={(value) => setPermission(area, action, value)}
                          trackColor={{ false: colors.border, true: colors.primary }}
                        />
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable onPress={() => setPermissionTarget(null)} style={styles.cancelButton}><Text style={styles.cancelText}>Cancel</Text></Pressable>
              <Pressable disabled={operatingId === permissionTarget?.id} onPress={() => void savePermissions()} style={[styles.primary, operatingId === permissionTarget?.id && styles.disabled]}><Text style={styles.primaryText}>{operatingId === permissionTarget?.id ? 'Saving…' : 'Save access'}</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}

function ModalHeader({ title, close }: { title: string; close: () => void }) {
  return <View style={styles.modalHeader}><Text style={styles.modalTitle}>{title}</Text><Pressable onPress={close}><Ionicons name="close" size={21} color={colors.muted} /></Pressable></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 8, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primarySoft },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  subtitle: { color: colors.muted, fontSize: 11, marginTop: 3 },
  add: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  searchWrap: { height: 46, margin: 12, marginBottom: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  search: { flex: 1, color: colors.text, fontSize: 13 },
  stats: { flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingBottom: 4 },
  stat: { flex: 1, padding: 11, borderRadius: 13, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  statValue: { color: colors.text, fontSize: 15, fontWeight: '700' },
  statLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  list: { padding: 12, gap: 8, paddingBottom: 35, flexGrow: 1 },
  groupTitle: { color: colors.text, fontSize: 14, fontWeight: '700', marginBottom: 3 },
  invites: { gap: 7, marginBottom: 8 },
  inviteCard: { minHeight: 66, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  memberCard: { minHeight: 82, padding: 11, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 15, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  avatar: { width: 38, height: 38, borderRadius: 13, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.primaryForeground, fontSize: 15, fontWeight: '700' },
  memberName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 10, marginTop: 3 },
  roleBadge: { alignSelf: 'flex-start', marginTop: 5, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8, backgroundColor: colors.primarySoft },
  roleText: { color: colors.primaryForeground, textTransform: 'capitalize', fontSize: 9, fontWeight: '700' },
  memberActions: { gap: 4 },
  iconButton: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.backgroundSecondary },
  empty: { padding: 32, textAlign: 'center', color: colors.muted, fontSize: 13 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.veil },
  modal: { maxHeight: '85%', padding: 18, paddingBottom: 28, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: colors.surfaceElevated },
  permissionsModal: { height: '92%', padding: 16, paddingBottom: 24, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: colors.surfaceElevated },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  label: { color: colors.text, fontSize: 12, fontWeight: '600', marginTop: 8, marginBottom: 5 },
  input: { minHeight: 46, borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, backgroundColor: colors.card, color: colors.text, fontSize: 14 },
  roleList: { maxHeight: 300, marginTop: 6 },
  roleOption: { minHeight: 44, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  roleOptionActive: { backgroundColor: colors.primarySoft },
  roleOptionText: { color: colors.text, fontSize: 13, textTransform: 'capitalize' },
  roleOptionTextActive: { color: colors.primaryForeground, fontWeight: '700' },
  hint: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 5 },
  primary: { minHeight: 47, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.primary, marginTop: 12 },
  primaryText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  permissionHeading: { gap: 5, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  permissionAreaTitle: { flex: 1, minWidth: 104, color: colors.text, fontSize: 11, fontWeight: '700' },
  permissionActionHeading: { color: colors.muted, fontSize: 9 },
  permissionList: { flex: 1 },
  permissionRow: { paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 5 },
  permissionActions: { flexDirection: 'row', justifyContent: 'space-between', gap: 2 },
  permissionAction: { flex: 1, alignItems: 'center', gap: 1 },
  permissionActionLabel: { color: colors.muted, fontSize: 8, fontWeight: '600' },
  modalActions: { flexDirection: 'row', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border },
  cancelButton: { minHeight: 47, flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 13, fontWeight: '700' },
});
