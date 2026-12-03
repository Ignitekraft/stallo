import { supabase } from './supabase';

export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve';

export async function hasNativePermission(
  userId: string,
  organizationId: string,
  area: string,
  action: PermissionAction,
) {
  const { data, error } = await supabase.rpc('has_org_permission', {
    _user_id: userId,
    _organization_id: organizationId,
    _area: area,
    _action: action,
  });
  if (error) throw error;
  return data === true;
}
