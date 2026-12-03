import { supabase } from './supabase';

export type PosDiscountMode = 'AMOUNT' | 'PERCENT';

export async function getNativeWorkspace(userId: string) {
  const { data: member, error: memberError } = await supabase
    .from('organization_members')
    .select('organization_id, role, organizations(name, plan)')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (memberError) throw memberError;

  const organizationId = (member as any)?.organization_id as string | undefined;
  if (!organizationId) return {
    organizationId: null,
    organizationName: 'USER',
    logoUrl: null,
    role: null,
    branchName: '__ALL__',
    currency: '₦',
    taxRate: 0,
    taxLabel: 'VAT',
    posDiscountMode: 'AMOUNT' as const,
  };

  const [{ data: settings }, { data: branches }] = await Promise.all([
    supabase.from('organization_settings').select('business_name,currency,currency_symbol,tax_rate,tax_label,logo_url,pos_discount_mode').eq('organization_id', organizationId).maybeSingle(),
    supabase.from('branches').select('name').eq('organization_id', organizationId).order('name').limit(20),
  ]);

  return {
    organizationId,
    organizationName: (settings as any)?.business_name || (member as any)?.organizations?.name || 'USER',
    logoUrl: (settings as any)?.logo_url ?? null,
    role: (member as any)?.role ?? null,
    branchName: (branches?.[0] as any)?.name ?? '__ALL__',
    currency: (settings as any)?.currency_symbol || '₦',
    taxRate: Number((settings as any)?.tax_rate) || 0,
    taxLabel: String((settings as any)?.tax_label ?? 'VAT').trim().toUpperCase() === 'TAX' ? 'Tax' : 'VAT',
    posDiscountMode: settings?.pos_discount_mode === 'PERCENT' ? 'PERCENT' as const : 'AMOUNT' as const,
  };
}
