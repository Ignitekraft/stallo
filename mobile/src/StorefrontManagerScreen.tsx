import React, { useCallback, useMemo, useState } from 'react';
import { Alert, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text as NativeText, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons, type AppIconName } from './AppIcon';
import { AppText as Text } from './Typography';
import { colors } from './theme';
import { supabase } from './supabase';
import { getNativeWorkspace } from './workspace';

type StoreType = 'products' | 'services' | 'combined';
type StorefrontTemplate = 'minimal' | 'editorial' | 'bold' | 'market' | 'heritage' | 'service_studio' | 'service_portfolio' | 'service_appointments' | 'service_wellness' | 'service_practice' | 'combined_collective' | 'combined_workshop';

type Storefront = {
  id: string;
  organization_id: string;
  slug: string;
  store_name: string;
  store_type: StoreType;
  contact_whatsapp: string | null;
  is_published: boolean;
  template_key: StorefrontTemplate;
  theme: {
    primary?: string;
    accent?: string;
    surface?: string;
    text?: string;
    font?: string;
    product_layout?: 'grid' | 'editorial' | 'list';
    card_style?: 'bordered' | 'elevated' | 'minimal';
    button_shape?: 'soft' | 'pill' | 'square';
    service_layout?: 'cards' | 'list' | 'editorial';
  };
  content: {
    headline?: string;
    description?: string;
    announcement?: string;
    about?: string;
    hero_image_url?: string;
    contact_intro?: string;
    contact_email?: string;
    contact_phone?: string;
    contact_address?: string;
    shipping_policy?: string;
    returns_policy?: string;
    privacy_policy?: string;
    terms?: string;
    services_intro?: string;
    booking_cta?: string;
    booking_policy?: string;
    preparation_info?: string;
  };
  checkout_modes: string[];
  pickup_enabled: boolean;
  local_delivery_enabled: boolean;
  delivery_instructions: string | null;
  inventory_branch: string | null;
  custom_domain: string | null;
  custom_domain_verified: boolean;
  custom_domain_verification_token: string;
};

type Draft = Omit<Storefront, 'id' | 'organization_id' | 'custom_domain_verified' | 'custom_domain_verification_token'>;

type StorefrontOrder = {
  id: string;
  order_id: string;
  checkout_mode: string;
  fulfillment_method: string;
  delivery_address: string | null;
  customer_note: string | null;
  created_at: string;
  order: {
    reference_id: string | null;
    status: string;
    total_amount: number | string;
    customers: { name: string; email: string | null; phone: string | null } | null;
  } | null;
};

type PreviewProduct = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  image_url: string | null;
  base_price: number | string;
};
type PreviewService = {
  id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  price: number | string;
};

const emptyDraft = (name = 'My Store', branch: string | null = null): Draft => ({
  slug: '',
  store_name: name,
  store_type: 'products',
  contact_whatsapp: '',
  is_published: false,
  template_key: 'minimal',
  theme: {
    primary: '#00FEE0',
    accent: '#E6FFF9',
    surface: '#ffffff',
    text: '#1c2927',
    font: 'modern',
    product_layout: 'grid',
    card_style: 'bordered',
    button_shape: 'soft',
  },
  content: {
    headline: '',
    description: '',
    announcement: '',
    about: '',
    hero_image_url: '',
    contact_intro: '',
    contact_email: '',
    contact_phone: '',
    contact_address: '',
    shipping_policy: '',
    returns_policy: '',
    privacy_policy: '',
    terms: '',
    services_intro: '',
    booking_cta: 'Request appointment',
    booking_policy: '',
    preparation_info: '',
  },
  checkout_modes: ['ORDER_REQUEST', 'CONTACT'],
  pickup_enabled: true,
  local_delivery_enabled: true,
  delivery_instructions: '',
  inventory_branch: branch,
  custom_domain: '',
});

const productTemplates: Array<{ key: StorefrontTemplate; title: string; caption: string }> = [
  { key: 'minimal', title: 'Studio', caption: 'Calm, clean and product-first' },
  { key: 'editorial', title: 'Gallery', caption: 'Image-led with room to tell your story' },
  { key: 'bold', title: 'Spotlight', caption: 'High-impact product features' },
  { key: 'market', title: 'Market', caption: 'Browse-friendly, dense and category-led' },
  { key: 'heritage', title: 'Heritage', caption: 'Warm, crafted and story-driven' },
];
const serviceTemplates: Array<{ key: StorefrontTemplate; title: string; caption: string }> = [
  { key: 'service_studio', title: 'Appointment Studio', caption: 'Elegant service menu with clear booking actions' },
  { key: 'service_portfolio', title: 'Portfolio', caption: 'Lead with your work, practice and expertise' },
  { key: 'service_appointments', title: 'Consultation', caption: 'A focused, appointment-first experience' },
  { key: 'service_wellness', title: 'Wellness Retreat', caption: 'Warm, restorative design for personal care and wellbeing' },
  { key: 'service_practice', title: 'Expert Practice', caption: 'A confident, structured home for professional services' },
];
const combinedTemplates: Array<{ key: StorefrontTemplate; title: string; caption: string }> = [
  { key: 'minimal', title: 'Studio + Shop', caption: 'A calm home for services and products' },
  { key: 'editorial', title: 'Gallery + Shop', caption: 'Editorial storytelling for your full business' },
  { key: 'market', title: 'Market + Services', caption: 'A browse-friendly mix of items and appointments' },
  { key: 'combined_collective', title: 'The Collective', caption: 'Image-led stories that connect your products and services' },
  { key: 'combined_workshop', title: 'Workshop & Store', caption: 'A hands-on business layout with clear paths to shop or book' },
];
const storeTypeOptions: Array<{ key: StoreType; title: string; description: string }> = [
  { key: 'products', title: 'Products', description: 'Sell items online' },
  { key: 'services', title: 'Services', description: 'Accept appointment requests' },
  { key: 'combined', title: 'Both', description: 'Products and services' },
];

function templatesForType(type: StoreType) {
  if (type === 'services') return serviceTemplates;
  if (type === 'combined') return combinedTemplates;
  return productTemplates;
}

const colorPalettes = [
  { name: 'Jade', primary: '#00FEE0', accent: '#E6FFF9', surface: '#ffffff', text: '#1c2927' },
  { name: 'Terracotta', primary: '#b44c35', accent: '#faeee9', surface: '#fffaf7', text: '#30231f' },
  { name: 'Cobalt', primary: '#3559b7', accent: '#edf1ff', surface: '#ffffff', text: '#1e263b' },
  { name: 'Plum', primary: '#743d70', accent: '#f5edf4', surface: '#fffaff', text: '#302530' },
  { name: 'Citrus', primary: '#596c12', accent: '#f0f3d9', surface: '#fffef7', text: '#2a2e19' },
  { name: 'Ocean', primary: '#176a89', accent: '#e6f3f8', surface: '#f9fdff', text: '#1a2c35' },
  { name: 'Saffron', primary: '#9a5d08', accent: '#fff2d6', surface: '#fffdf8', text: '#332919' },
  { name: 'Rosewood', primary: '#963f55', accent: '#faedf0', surface: '#fffafb', text: '#332329' },
  { name: 'Midnight', primary: '#4e58c7', accent: '#e9eaff', surface: '#171a2d', text: '#f4f4ff' },
  { name: 'Monochrome', primary: '#292929', accent: '#eeeeec', surface: '#ffffff', text: '#202020' },
];

const typographyOptions = [
  { key: 'modern', label: 'Modern' },
  { key: 'editorial', label: 'Editorial' },
  { key: 'rounded', label: 'Rounded' },
  { key: 'humanist', label: 'Humanist' },
  { key: 'book', label: 'Book serif' },
  { key: 'display', label: 'Display' },
  { key: 'mono', label: 'Mono' },
] as const;

const checkoutOptions: Array<{ key: string; title: string; caption: string; icon: AppIconName }> = [
  { key: 'ORDER_REQUEST', title: 'Request order', caption: 'Receive the order in Stallo and confirm payment directly with the customer', icon: 'receipt-outline' },
  { key: 'CONTACT', title: 'Contact us', caption: 'Let shoppers enquire by WhatsApp', icon: 'mail-outline' },
];

export default function StorefrontManagerScreen() {
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [defaultBranch, setDefaultBranch] = useState<string | null>(null);
  const [previewProducts, setPreviewProducts] = useState<PreviewProduct[]>([]);
  const [previewServices, setPreviewServices] = useState<PreviewService[]>([]);
  const [storefront, setStorefront] = useState<Storefront | null>(null);
  const [recentOrders, setRecentOrders] = useState<StorefrontOrder[]>([]);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [domainRoot, setDomainRoot] = useState('');
  const [currencySymbol, setCurrencySymbol] = useState('₦');
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const user = sessionData.session?.user;
      if (!user) throw new Error('Sign in to manage your online store.');
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setCurrencySymbol(workspace.currency || '₦');
      setLogoUrl(workspace.logoUrl);
      const role = String(workspace.role ?? '').toLowerCase();
      setCanManage(role === 'owner' || role === 'manager');
      if (!workspace.organizationId) {
        setStorefront(null);
        setRecentOrders([]);
        setDefaultBranch(null);
        setPreviewProducts([]);
        setPreviewServices([]);
        setDraft(emptyDraft(workspace.organizationName));
        return;
      }

      const [storeResult, branchesResult, configResponse, productsResult, servicesResult] = await Promise.all([
        supabase.from('storefronts').select('*').eq('organization_id', workspace.organizationId).maybeSingle(),
        supabase.from('branches').select('name').eq('organization_id', workspace.organizationId).order('name'),
        fetch(`${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/storefront?config=1`, {
          headers: { apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '' },
        }),
        supabase.from('products').select('id,name,description,category,image_url,base_price')
          .eq('organization_id', workspace.organizationId).order('name').limit(50),
        supabase.from('services').select('id,name,description,duration_minutes,price')
          .eq('organization_id', workspace.organizationId).eq('active', true).order('name').limit(6),
      ]);
      if (storeResult.error) throw storeResult.error;
      if (branchesResult.error) throw branchesResult.error;
      if (productsResult.error) throw productsResult.error;
      if (servicesResult.error) throw servicesResult.error;
      if (!configResponse.ok) throw new Error('Could not load storefront domain settings.');
      const config = await configResponse.json() as { domain_root?: string };
      if (!config.domain_root) throw new Error('The storefront domain is not configured.');
      setDomainRoot(config.domain_root);
      const branchNames = (branchesResult.data ?? []).map((item) => item.name);
      const workspaceDefaultBranch = branchNames[0] ?? (workspace.branchName === '__ALL__' ? null : workspace.branchName);
      const savedBranch = (storeResult.data as Storefront | null)?.inventory_branch;
      const branch = savedBranch && branchNames.includes(savedBranch) ? savedBranch : workspaceDefaultBranch;
      setDefaultBranch(branch);
      const products = productsResult.data ?? [];
      setPreviewServices((servicesResult.data ?? []) as PreviewService[]);
      if (products.length && branch) {
        const { data: inventory, error: inventoryError } = await supabase.from('inventory')
          .select('product_id,current_stock')
          .eq('organization_id', workspace.organizationId)
          .eq('branch_name', branch)
          .in('product_id', products.map((product) => product.id));
        if (inventoryError) throw inventoryError;
        const stockByProduct = new Map((inventory ?? []).map((row) => [row.product_id, Number(row.current_stock ?? 0)]));
        setPreviewProducts(products.filter((product) => (stockByProduct.get(product.id) ?? 0) > 0).slice(0, 4) as PreviewProduct[]);
      } else {
        setPreviewProducts([]);
      }
      if (storeResult.data) {
        const row = storeResult.data as Storefront;
        const supportedCheckoutModes = row.checkout_modes.filter((mode) => mode === 'ORDER_REQUEST' || mode === 'CONTACT');
        setStorefront(row);
        setDraft({
          slug: row.slug,
          store_name: row.store_name,
          store_type: row.store_type ?? 'products',
          contact_whatsapp: row.contact_whatsapp ?? '',
          is_published: row.is_published,
          template_key: row.template_key,
          theme: { ...emptyDraft().theme, ...row.theme },
          content: { ...emptyDraft().content, ...row.content },
          checkout_modes: supportedCheckoutModes.length ? supportedCheckoutModes : ['ORDER_REQUEST'],
          pickup_enabled: row.pickup_enabled,
          local_delivery_enabled: row.local_delivery_enabled,
          delivery_instructions: row.delivery_instructions ?? '',
          inventory_branch: branch,
          custom_domain: row.custom_domain ?? '',
        });
        const { data: orderDetails, error: detailsError } = await supabase
          .from('storefront_order_details')
          .select('id,order_id,checkout_mode,fulfillment_method,delivery_address,customer_note,created_at')
          .eq('storefront_id', row.id)
          .order('created_at', { ascending: false })
          .limit(10);
        if (detailsError) throw detailsError;
        const details = orderDetails ?? [];
        if (details.length) {
          const { data: orders, error: ordersError } = await supabase
            .from('orders')
            .select('id,reference_id,status,total_amount,customers(name,email,phone)')
            .in('id', details.map((detail) => detail.order_id));
          if (ordersError) throw ordersError;
          const ordersById = new Map((orders ?? []).map((order) => [order.id, order]));
          setRecentOrders(details.map((detail) => ({
            ...detail,
            order: ordersById.get(detail.order_id) ?? null,
          })) as StorefrontOrder[]);
        } else {
          setRecentOrders([]);
        }
      } else {
        setRecentOrders([]);
        const slug = workspace.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
        setDraft({
          ...emptyDraft(workspace.organizationName, branch),
          slug,
        });
      }
    } catch (error) {
      console.error('Could not load storefront settings:', error);
      Alert.alert('Store setup unavailable', error instanceof Error ? error.message : 'We could not load your store settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const storeUrl = useMemo(() => {
    if (storefront?.custom_domain && storefront.custom_domain_verified) return `https://${storefront.custom_domain}`;
    return draft.slug && domainRoot ? `https://${draft.slug}.${domainRoot}` : '';
  }, [domainRoot, draft.slug, storefront]);

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const hasProducts = draft.store_type !== 'services';
  const hasServices = draft.store_type !== 'products';

  const changeStoreType = (storeType: StoreType) => {
    const availableTemplates = templatesForType(storeType);
    setDraft((current) => ({
      ...current,
      store_type: storeType,
      template_key: availableTemplates.some((template) => template.key === current.template_key)
        ? current.template_key
        : availableTemplates[0].key,
    }));
  };

  const save = async () => {
    if (!organizationId || !canManage) return;
    const slug = draft.slug.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/.test(slug)) {
      Alert.alert('Choose a valid subdomain', 'Use 1–50 lowercase letters, numbers, or hyphens; do not start or end with a hyphen.');
      return;
    }
    if (!draft.store_name.trim()) {
      Alert.alert('Store name required', 'Add the name shoppers will see on your store.');
      return;
    }
    if (!defaultBranch) {
      Alert.alert('Branch required', 'Add a branch in your workspace before creating an online store.');
      return;
    }
    const hasProducts = draft.store_type !== 'services';
    if (hasProducts && !draft.checkout_modes.length) {
      Alert.alert('Choose a checkout option', 'Enable at least one way for shoppers to place orders.');
      return;
    }
    if (hasProducts && draft.checkout_modes.includes('ORDER_REQUEST')
      && !draft.pickup_enabled && !draft.local_delivery_enabled) {
      Alert.alert('Choose a fulfilment option', 'Enable pickup or local delivery for online orders.');
      return;
    }
    const contactWhatsApp = draft.contact_whatsapp?.trim() || null;
    const contactDigits = contactWhatsApp?.replace(/\D/g, '') ?? '';
    if (hasProducts && draft.checkout_modes.includes('CONTACT')
      && (!contactWhatsApp || !/^\+?[\d\s().-]{8,20}$/.test(contactWhatsApp) || contactDigits.length < 8 || contactDigits.length > 15)) {
      Alert.alert('Add a WhatsApp number', 'Enter a contact number with country code so shoppers can send enquiries.');
      return;
    }
    const domain = draft.custom_domain?.trim().toLowerCase() || null;
    if (domain) {
      try {
        const parsed = new URL(`https://${domain}`);
        if (parsed.hostname !== domain || parsed.pathname !== '/') throw new Error();
      } catch {
        Alert.alert('Invalid custom domain', 'Enter a domain such as shop.example.com without a protocol or path.');
        return;
      }
    }
    const primary = draft.theme.primary?.trim() || '';
    const accent = draft.theme.accent?.trim() || '';
    const surface = draft.theme.surface?.trim() || '#ffffff';
    const text = draft.theme.text?.trim() || '#1c2927';
    if (![primary, accent, surface, text].every((value) => /^#[0-9a-fA-F]{6}$/.test(value))) {
      Alert.alert('Check your brand colors', 'Use six-digit hex colors such as #00FEE0.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...draft,
        inventory_branch: defaultBranch,
        slug,
        store_name: draft.store_name.trim(),
        custom_domain: domain,
        contact_whatsapp: contactWhatsApp,
        delivery_instructions: draft.delivery_instructions?.trim() || null,
        content: Object.fromEntries(Object.entries(draft.content).map(([key, value]) => [key, value?.trim() ?? ''])),
        theme: { ...draft.theme, primary, accent, surface, text },
        organization_id: organizationId,
      };
      const result = storefront
        ? await supabase.from('storefronts').update(payload).eq('organization_id', organizationId).eq('id', storefront.id).select('*').single()
        : await supabase.from('storefronts').insert(payload).select('*').single();
      if (result.error) throw result.error;
      setStorefront(result.data as Storefront);
      setDraft((current) => ({ ...current, custom_domain: result.data.custom_domain ?? '' }));
      Alert.alert('Store saved', draft.is_published ? 'Your online store is published.' : 'Your store is saved as a draft.');
    } catch (error) {
      console.error('Could not save storefront settings:', error);
      Alert.alert('Could not save store', error instanceof Error ? error.message : 'Please try saving again.');
    } finally {
      setSaving(false);
    }
  };

  const verifyDomain = async () => {
    if (!storefront?.id || !draft.custom_domain) return;
    setVerifying(true);
    try {
      const { data, error } = await supabase.functions.invoke('storefront', {
        body: { action: 'verify-domain', storefront_id: storefront.id },
      });
      if (error) throw error;
      await load();
      if (data?.verified) {
        Alert.alert('Domain verified', 'Your custom domain is verified. It must also be attached to the Stallo storefront project in Vercel.');
      } else if (data?.record?.name && data?.record?.value) {
        Alert.alert('Add this DNS record', `TXT\nName: ${data.record.name}\nValue: ${data.record.value}`);
      } else {
        throw new Error('The domain verification response was incomplete.');
      }
    } catch (error) {
      console.error('Could not verify custom domain:', error);
      Alert.alert('Domain verification failed', error instanceof Error ? error.message : 'Check your DNS record and try again.');
    } finally {
      setVerifying(false);
    }
  };

  const toggleMode = (mode: string) => {
    const next = draft.checkout_modes.includes(mode)
      ? draft.checkout_modes.filter((item) => item !== mode)
      : [...draft.checkout_modes, mode];
    update('checkout_modes', next);
  };

  const chooseHeroImage = async () => {
    if (!organizationId || uploadingHero) return;
    setUploadingHero(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) throw new Error('Allow photo library access to choose a store banner.');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [16, 9],
        quality: 0.85,
      });
      if (result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      const response = await fetch(asset.uri);
      if (!response.ok) throw new Error('The selected photo could not be read.');
      const imageData = await response.arrayBuffer();
      const requestedExtension = asset.fileName?.split('.').pop()?.toLowerCase()
        || asset.mimeType?.split('/').pop()?.toLowerCase()
        || 'jpg';
      const extension = /^[a-z0-9]+$/.test(requestedExtension) ? requestedExtension : 'jpg';
      const contentType = asset.mimeType || 'image/jpeg';
      const path = `${organizationId}/storefront-hero-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
      const { error } = await supabase.storage.from('branding').upload(path, imageData, { contentType, upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from('branding').getPublicUrl(path);
      setDraft((current) => ({
        ...current,
        content: { ...current.content, hero_image_url: data.publicUrl },
      }));
    } catch (error) {
      console.error('Could not upload storefront banner:', error);
      Alert.alert('Could not add banner image', error instanceof Error ? error.message : 'Choose another photo and try again.');
    } finally {
      setUploadingHero(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.appBar}>
        <AppBackButton accessibilityLabel="Back to More" onPress={() => router.back()} style={styles.appBarBack} iconSize={20} label="More" labelStyle={styles.appBarBackText} />
        <Text style={styles.appBarTitle}>Online store</Text>
        <View style={styles.appBarSide} />
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.subtitle}>Choose what your website is for, then customize the experience.</Text>
        <Pressable disabled={loading} onPress={() => setPreviewVisible(true)} style={[styles.previewButton, loading && styles.disabled]}>
          <Ionicons name="eye-outline" size={18} color={colors.primary} />
          <Text style={styles.previewButtonText}>Preview your store</Text>
        </Pressable>
        {!canManage && !loading && <Text style={styles.error}>Only workspace owners and managers can manage the store.</Text>}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Store identity</Text>
          <Field label="Store name" value={draft.store_name} onChangeText={(value) => update('store_name', value)} placeholder="My Store" />
          <Field label="Subdomain" value={draft.slug} onChangeText={(value) => update('slug', value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} placeholder="your-store" autoCapitalize="none" />
          {!!storeUrl && (storefront?.is_published
            ? <Pressable onPress={() => void Linking.openURL(storeUrl).catch((error: unknown) => {
              console.error('Could not open published store:', error);
              Alert.alert('Could not open store', 'Check your internet connection and try again.');
            })}><Text style={styles.url}>Open published store · {storeUrl}</Text></Pressable>
            : <Text style={styles.url}>{storeUrl}</Text>)}
          <Field label="Custom domain (optional)" value={draft.custom_domain ?? ''} onChangeText={(value) => update('custom_domain', value.toLowerCase())} placeholder="shop.yourdomain.com" autoCapitalize="none" />
          {draft.custom_domain ? (
            <View style={styles.domainBox}>
              <Text style={styles.helper}>{storefront?.custom_domain_verified ? 'Verified' : 'Add a TXT record to verify this domain.'}</Text>
              {storefront?.custom_domain_verification_token && !storefront.custom_domain_verified && (
                <Text selectable style={styles.domainToken}>{`_tapkobo-store.${draft.custom_domain}  TXT  ${storefront.custom_domain_verification_token}`}</Text>
              )}
              {storefront?.id && <Pressable disabled={verifying} onPress={() => void verifyDomain()} style={styles.secondaryButton}><Text style={styles.secondaryText}>{verifying ? 'Checking…' : 'Verify domain'}</Text></Pressable>}
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>What do you offer online?</Text>
          <Text style={styles.helper}>Choose what shoppers will see. You can change this later.</Text>
          <View style={styles.storeTypeRow}>
            {storeTypeOptions.map((option) => (
              <Pressable
                key={option.key}
                accessibilityRole="button"
                accessibilityState={{ selected: draft.store_type === option.key }}
                onPress={() => changeStoreType(option.key)}
                style={[styles.storeTypeChoice, draft.store_type === option.key && styles.storeTypeChoiceSelected]}
              >
                <Text style={[styles.storeTypeTitle, draft.store_type === option.key && styles.choiceTextSelected]}>{option.title}</Text>
                <Text style={styles.storeTypeDescription}>{option.description}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Choose a starting template</Text>
          <Text style={styles.helper}>Pick a {hasServices && !hasProducts ? 'service website' : hasServices ? 'combined website' : 'product store'} layout, then make it yours.</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.templateRow}>
            {templatesForType(draft.store_type).map((template) => (
              <TemplateCard
                key={template.key}
                template={template}
                selected={draft.template_key === template.key}
                onPress={() => update('template_key', template.key)}
              />
            ))}
          </ScrollView>
          <Text style={styles.label}>Color palette</Text>
          <View style={styles.paletteRow}>
            {colorPalettes.map((palette) => {
              const selected = draft.theme.primary?.toLowerCase() === palette.primary.toLowerCase();
              return (
                <Pressable
                  key={palette.name}
                  accessibilityRole="button"
                  accessibilityLabel={`${palette.name} color palette${selected ? ', selected' : ''}`}
                  onPress={() => update('theme', {
                    ...draft.theme,
                    primary: palette.primary,
                    accent: palette.accent,
                    surface: palette.surface,
                    text: palette.text,
                  })}
                  style={[styles.paletteChoice, selected && styles.paletteChoiceSelected]}
                >
                  <View style={[styles.paletteDot, { backgroundColor: palette.primary }]} />
                  <Text style={[styles.paletteLabel, selected && styles.choiceTextSelected]}>{palette.name}</Text>
                </Pressable>
              );
            })}
          </View>
          <Field label="Primary color" value={draft.theme.primary ?? ''} onChangeText={(value) => update('theme', { ...draft.theme, primary: value })} placeholder="#00FEE0" autoCapitalize="none" />
          <Field label="Accent color" value={draft.theme.accent ?? ''} onChangeText={(value) => update('theme', { ...draft.theme, accent: value })} placeholder="#E6FFF9" autoCapitalize="none" />
          <Field label="Page background color" value={draft.theme.surface ?? ''} onChangeText={(value) => update('theme', { ...draft.theme, surface: value })} placeholder="#ffffff" autoCapitalize="none" />
          <Field label="Text color" value={draft.theme.text ?? ''} onChangeText={(value) => update('theme', { ...draft.theme, text: value })} placeholder="#1c2927" autoCapitalize="none" />
          <View style={styles.field}>
            <Text style={styles.label}>Typography</Text>
            <View style={styles.choiceRow}>
              {typographyOptions.map(({ key, label }) => (
                <Choice key={key} label={label} selected={draft.theme.font === key} onPress={() => update('theme', { ...draft.theme, font: key })} />
              ))}
            </View>
          </View>
          {hasProducts && <View style={styles.field}>
            <Text style={styles.label}>Product arrangement</Text>
            <View style={styles.choiceRow}>
              <Choice label="Grid" selected={(draft.theme.product_layout ?? 'grid') === 'grid'} onPress={() => update('theme', { ...draft.theme, product_layout: 'grid' })} />
              <Choice label="Editorial" selected={draft.theme.product_layout === 'editorial'} onPress={() => update('theme', { ...draft.theme, product_layout: 'editorial' })} />
              <Choice label="List" selected={draft.theme.product_layout === 'list'} onPress={() => update('theme', { ...draft.theme, product_layout: 'list' })} />
            </View>
          </View>}
          {hasProducts && <View style={styles.field}>
            <Text style={styles.label}>Product card style</Text>
            <View style={styles.choiceRow}>
              <Choice label="Bordered" selected={(draft.theme.card_style ?? 'bordered') === 'bordered'} onPress={() => update('theme', { ...draft.theme, card_style: 'bordered' })} />
              <Choice label="Elevated" selected={draft.theme.card_style === 'elevated'} onPress={() => update('theme', { ...draft.theme, card_style: 'elevated' })} />
              <Choice label="Minimal" selected={draft.theme.card_style === 'minimal'} onPress={() => update('theme', { ...draft.theme, card_style: 'minimal' })} />
            </View>
          </View>}
          {hasServices && <View style={styles.field}>
            <Text style={styles.label}>Service presentation</Text>
            <View style={styles.choiceRow}>
              <Choice label="Cards" selected={(draft.theme.service_layout ?? 'cards') === 'cards'} onPress={() => update('theme', { ...draft.theme, service_layout: 'cards' })} />
              <Choice label="List" selected={draft.theme.service_layout === 'list'} onPress={() => update('theme', { ...draft.theme, service_layout: 'list' })} />
              <Choice label="Editorial" selected={draft.theme.service_layout === 'editorial'} onPress={() => update('theme', { ...draft.theme, service_layout: 'editorial' })} />
            </View>
          </View>}
          <View style={styles.field}>
            <Text style={styles.label}>Button shape</Text>
            <View style={styles.choiceRow}>
              <Choice label="Soft" selected={(draft.theme.button_shape ?? 'soft') === 'soft'} onPress={() => update('theme', { ...draft.theme, button_shape: 'soft' })} />
              <Choice label="Pill" selected={draft.theme.button_shape === 'pill'} onPress={() => update('theme', { ...draft.theme, button_shape: 'pill' })} />
              <Choice label="Square" selected={draft.theme.button_shape === 'square'} onPress={() => update('theme', { ...draft.theme, button_shape: 'square' })} />
            </View>
          </View>
          <View style={styles.bannerField}>
            <Text style={styles.label}>Website banner</Text>
            <Text style={styles.helper}>Add a wide photo to make the top of your website yours.</Text>
            {draft.content.hero_image_url ? (
              <View style={styles.bannerPreview}>
                <Image source={{ uri: draft.content.hero_image_url }} style={styles.bannerImage} resizeMode="cover" />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Remove store banner"
                  onPress={() => update('content', { ...draft.content, hero_image_url: '' })}
                  style={styles.removeBanner}
                >
                  <Ionicons name="close" size={17} color="#ffffff" />
                </Pressable>
              </View>
            ) : null}
            <Pressable disabled={uploadingHero} onPress={() => void chooseHeroImage()} style={[styles.imageButton, uploadingHero && styles.disabled]}>
              <Ionicons name="image-outline" size={18} color={colors.primary} />
              <Text style={styles.imageButtonText}>{uploadingHero ? 'Uploading…' : draft.content.hero_image_url ? 'Change banner photo' : 'Choose banner photo'}</Text>
            </Pressable>
          </View>
          <Field label="Hero headline" value={draft.content.headline ?? ''} onChangeText={(value) => update('content', { ...draft.content, headline: value })} placeholder={hasServices && !hasProducts ? 'Expert care, made personal' : 'Find your new favorite'} />
          <Field label="Hero description" value={draft.content.description ?? ''} onChangeText={(value) => update('content', { ...draft.content, description: value })} placeholder={hasServices && !hasProducts ? 'Introduce your practice and the services you offer' : 'A short introduction to your store'} multiline />
          <Field label="Announcement bar" value={draft.content.announcement ?? ''} onChangeText={(value) => update('content', { ...draft.content, announcement: value })} placeholder={hasServices && !hasProducts ? 'Now accepting appointment requests' : 'New arrivals now available'} />
          <Field label={hasServices && !hasProducts ? 'About your practice' : hasServices ? 'About your business' : 'About your store'} value={draft.content.about ?? ''} onChangeText={(value) => update('content', { ...draft.content, about: value })} placeholder={hasServices && !hasProducts ? 'Share your approach, experience and what clients can expect' : hasServices ? 'Introduce your business and how your products and services work together' : 'Tell shoppers what makes your store special'} multiline />
          {hasServices && <>
            <Field label="Services introduction" value={draft.content.services_intro ?? ''} onChangeText={(value) => update('content', { ...draft.content, services_intro: value })} placeholder="A short introduction to your services" multiline />
            <Field label="Appointment button text" value={draft.content.booking_cta ?? ''} onChangeText={(value) => update('content', { ...draft.content, booking_cta: value })} placeholder="Request appointment" />
            <Field label="Booking policy" value={draft.content.booking_policy ?? ''} onChangeText={(value) => update('content', { ...draft.content, booking_policy: value })} placeholder="How appointment requests and confirmations work" multiline />
            <Field label="Before the appointment" value={draft.content.preparation_info ?? ''} onChangeText={(value) => update('content', { ...draft.content, preparation_info: value })} placeholder="What customers should know or bring" multiline />
          </>}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Website pages</Text>
          <Text style={styles.helper}>Build useful About, Contact and Policies pages for your {hasServices && !hasProducts ? 'clients' : 'customers'}. Add only the details you want to show publicly.</Text>
          <Field label="Contact page introduction" value={draft.content.contact_intro ?? ''} onChangeText={(value) => update('content', { ...draft.content, contact_intro: value })} placeholder={hasServices && !hasProducts ? 'Questions about a service or appointment? We are happy to help.' : 'Questions about an item or order? We are happy to help.'} multiline />
          <Field label="Contact email" value={draft.content.contact_email ?? ''} onChangeText={(value) => update('content', { ...draft.content, contact_email: value })} placeholder="hello@example.com" autoCapitalize="none" />
          <Field label="Contact phone" value={draft.content.contact_phone ?? ''} onChangeText={(value) => update('content', { ...draft.content, contact_phone: value })} placeholder="+234 801 234 5678" autoCapitalize="none" />
          <Field label={hasServices && !hasProducts ? 'Business address or service area' : 'Business address'} value={draft.content.contact_address ?? ''} onChangeText={(value) => update('content', { ...draft.content, contact_address: value })} placeholder="Address or service area" multiline />
          {hasProducts && <>
            <Field label="Shipping policy" value={draft.content.shipping_policy ?? ''} onChangeText={(value) => update('content', { ...draft.content, shipping_policy: value })} placeholder="Delivery areas, timing and charges" multiline />
            <Field label="Returns policy" value={draft.content.returns_policy ?? ''} onChangeText={(value) => update('content', { ...draft.content, returns_policy: value })} placeholder="Returns, exchanges and refunds" multiline />
          </>}
          <Field label="Privacy policy" value={draft.content.privacy_policy ?? ''} onChangeText={(value) => update('content', { ...draft.content, privacy_policy: value })} placeholder="How customer information is handled" multiline />
          <Field label="Terms of service" value={draft.content.terms ?? ''} onChangeText={(value) => update('content', { ...draft.content, terms: value })} placeholder="Terms for using your website, placing orders or requesting appointments" multiline />
        </View>

        {hasProducts && <View style={styles.card}>
          <Text style={styles.sectionTitle}>Ways to order</Text>
          <Field label="WhatsApp number (with country code)" value={draft.contact_whatsapp ?? ''} onChangeText={(value) => update('contact_whatsapp', value)} placeholder="+2348012345678" autoCapitalize="none" />
          {checkoutOptions.map((option) => (
            <View key={option.key} style={styles.optionRow}>
              <Ionicons name={option.icon} size={19} color={colors.primary} />
              <View style={styles.optionText}>
                <Text style={styles.label}>{option.title}</Text>
                <Text style={styles.helper}>{option.caption}</Text>
              </View>
              <Switch value={draft.checkout_modes.includes(option.key)} onValueChange={() => toggleMode(option.key)} trackColor={{ false: colors.border, true: colors.primary }} />
            </View>
          ))}
          <View style={styles.optionRow}>
            <Ionicons name="store-outline" size={20} color={colors.primary} />
            <View style={styles.optionText}><Text style={styles.label}>Pickup</Text><Text style={styles.helper}>Customers collect from your store.</Text></View>
            <Switch value={draft.pickup_enabled} onValueChange={(value) => update('pickup_enabled', value)} trackColor={{ false: colors.border, true: colors.primary }} />
          </View>
          <View style={styles.optionRow}>
            <Ionicons name="truck-outline" size={20} color={colors.primary} />
            <View style={styles.optionText}><Text style={styles.label}>Local delivery</Text><Text style={styles.helper}>Delivery charges are confirmed with the customer.</Text></View>
            <Switch value={draft.local_delivery_enabled} onValueChange={(value) => update('local_delivery_enabled', value)} trackColor={{ false: colors.border, true: colors.primary }} />
          </View>
          <Field label="Delivery instructions" value={draft.delivery_instructions ?? ''} onChangeText={(value) => update('delivery_instructions', value)} placeholder="Areas served, delivery times, or fee details" multiline />
        </View>}
        {hasServices && <View style={styles.card}>
          <Text style={styles.sectionTitle}>Appointment requests</Text>
          <Text style={styles.helper}>Shoppers can request a service and preferred time. You confirm each request in Bookings; no payment is taken until you follow up after confirmation.</Text>
          <Pressable onPress={() => router.push('/workspace/services')} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>Manage service catalog</Text>
          </Pressable>
        </View>}

        {storefront && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Recent online orders</Text>
            {recentOrders.length ? recentOrders.map((entry) => (
              <View key={entry.id} style={styles.orderCard}>
                <View style={styles.orderHeading}>
                  <Text style={styles.orderReference}>{entry.order?.reference_id ?? 'Online order'}</Text>
                  <Text style={styles.orderStatus}>{entry.order?.status ?? 'Unavailable'}</Text>
                </View>
                <Text style={styles.orderDetail}>{entry.order?.customers?.name ?? 'Customer'} · {entry.order?.customers?.email ?? 'No email'}</Text>
                {!!entry.order?.customers?.phone && <Text style={styles.orderDetail}>{entry.order.customers.phone}</Text>}
                <Text style={styles.orderDetail}>{entry.fulfillment_method === 'LOCAL_DELIVERY' ? 'Local delivery' : 'Pickup'} · {entry.checkout_mode === 'ORDER_REQUEST' ? 'Order request' : 'Online payment'}</Text>
                {entry.fulfillment_method === 'LOCAL_DELIVERY' && !!entry.delivery_address && <Text style={styles.orderDetail}>Address: {entry.delivery_address}</Text>}
                {!!entry.customer_note && <Text style={styles.orderDetail}>Note: {entry.customer_note}</Text>}
                {!!entry.order && <Text style={styles.orderTotal}>{currencySymbol}{Number(entry.order.total_amount).toLocaleString('en-NG', { maximumFractionDigits: 2 })}</Text>}
              </View>
            )) : <Text style={styles.helper}>New orders and order requests will appear here.</Text>}
          </View>
        )}

        <View style={styles.publishRow}>
          <View style={styles.optionText}><Text style={styles.label}>Publish store</Text><Text style={styles.helper}>Published stores are visible to shoppers.</Text></View>
          <Switch value={draft.is_published} onValueChange={(value) => update('is_published', value)} trackColor={{ false: colors.border, true: colors.primary }} />
        </View>
        <Pressable disabled={saving || loading || !canManage} onPress={() => void save()} style={[styles.saveButton, (saving || loading || !canManage) && styles.disabled]}>
          <Text style={styles.saveText}>{saving ? 'Saving…' : storefront ? 'Save store' : 'Create store'}</Text>
        </Pressable>
        {loading && <Text style={styles.helper}>Loading store settings…</Text>}
      </ScrollView>
      <Modal visible={previewVisible} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setPreviewVisible(false)}>
        <SafeAreaProvider>
          <StorefrontPreview
            draft={draft}
            products={previewProducts}
            services={previewServices}
            currencySymbol={currencySymbol}
            logoUrl={logoUrl}
            onClose={() => setPreviewVisible(false)}
          />
        </SafeAreaProvider>
      </Modal>
    </SafeAreaView>
  );
}

function StorefrontPreview({
  draft,
  products,
  services,
  currencySymbol,
  logoUrl,
  onClose,
}: {
  draft: Draft;
  products: PreviewProduct[];
  services: PreviewService[];
  currencySymbol: string;
  logoUrl: string | null;
  onClose: () => void;
}) {
  const primary = /^#[0-9a-f]{6}$/i.test(draft.theme.primary ?? '') ? String(draft.theme.primary) : '#00FEE0';
  const accent = /^#[0-9a-f]{6}$/i.test(draft.theme.accent ?? '') ? String(draft.theme.accent) : '#E6FFF9';
  const surface = /^#[0-9a-f]{6}$/i.test(draft.theme.surface ?? '') ? String(draft.theme.surface) : '#ffffff';
  const textColor = /^#[0-9a-f]{6}$/i.test(draft.theme.text ?? '') ? String(draft.theme.text) : '#1c2927';
  const hasProducts = draft.store_type !== 'services';
  const hasServices = draft.store_type !== 'products';
  const visibleProducts = hasProducts ? products : [];
  const visibleServices = hasServices ? services : [];
  const isBold = draft.template_key === 'bold' || draft.template_key === 'service_appointments' || draft.template_key === 'service_practice';
  const isEditorial = draft.template_key === 'editorial' || draft.template_key === 'service_portfolio' || draft.template_key === 'combined_collective';
  const isMarket = draft.template_key === 'market';
  const isHeritage = draft.template_key === 'heritage';
  const isServiceStudio = draft.template_key === 'service_studio';
  const isServicePractice = draft.template_key === 'service_practice';
  const isCombinedWorkshop = draft.template_key === 'combined_workshop';
  const serviceLayout = draft.theme.service_layout ?? 'cards';
  const heroImage = draft.content.hero_image_url;
  const titleFont = ['editorial', 'book', 'classic'].includes(draft.theme.font ?? '') || isEditorial || isHeritage || draft.template_key === 'service_wellness'
    ? 'Georgia'
    : draft.theme.font === 'rounded' ? 'Avenir Next'
      : draft.theme.font === 'mono' ? 'Menlo'
        : draft.theme.font === 'humanist' ? 'Trebuchet MS'
          : undefined;
  const typeface = titleFont ? { fontFamily: titleFont } : undefined;
  const headline = draft.content.headline?.trim() || (hasServices && !hasProducts ? 'Expert care, made personal' : 'Find your new favorite');
  const description = draft.content.description?.trim() || (hasServices && !hasProducts ? 'Explore services and request an appointment that works for you.' : 'A short introduction to your store will appear here.');
  const previewBackground = { backgroundColor: surface };
  const previewText = { color: textColor };

  return (
    <SafeAreaView style={styles.previewSafe}>
      <View style={styles.previewToolbar}>
        <Pressable onPress={onClose} style={styles.previewToolbarSide}>
          <Ionicons name="close" size={18} color={colors.text} />
          <Text style={styles.previewDoneText}>Edit store</Text>
        </Pressable>
        <Text style={styles.previewToolbarTitle}>Store preview</Text>
        <View style={styles.previewToolbarSide} />
      </View>
      <ScrollView contentContainerStyle={[styles.previewContent, previewBackground]}>
        {!!draft.content.announcement?.trim() && (
          <View style={[styles.previewAnnouncement, { backgroundColor: primary }]}>
            <NativeText style={[styles.previewAnnouncementText, typeface]}>{draft.content.announcement.trim()}</NativeText>
          </View>
        )}
        <View style={[styles.previewStoreHeader, previewBackground]}>
          <View style={styles.previewBrand}>
            {logoUrl
              ? <Image source={{ uri: logoUrl }} style={styles.previewLogo} resizeMode="cover" />
              : <View style={[styles.previewLogoFallback, { backgroundColor: accent }]}><Ionicons name={hasServices && !hasProducts ? 'calendar' : 'bag-outline'} size={19} color={primary} /></View>}
            <NativeText numberOfLines={1} style={[styles.previewStoreName, previewText, typeface]}>{draft.store_name.trim() || 'My Store'}</NativeText>
          </View>
          {hasProducts && <View style={[styles.previewBag, { backgroundColor: accent }]}><Ionicons name="bag-outline" size={17} color={primary} /></View>}
        </View>
        <View style={[styles.previewNavigation, previewBackground]}>
          <NativeText style={[styles.previewNavigationText, { color: primary }]}>Home</NativeText>
          {hasProducts && <NativeText style={[styles.previewNavigationText, previewText]}>Shop</NativeText>}
          {hasServices && <NativeText style={[styles.previewNavigationText, previewText]}>Services</NativeText>}
          <NativeText style={[styles.previewNavigationText, previewText]}>About</NativeText>
          <NativeText style={[styles.previewNavigationText, previewText]}>Contact</NativeText>
          <NativeText style={[styles.previewNavigationText, previewText]}>Policies</NativeText>
        </View>
        {isEditorial ? (
          <View style={[styles.previewGalleryHero, { backgroundColor: accent }]}>
            {heroImage
              ? <Image source={{ uri: heroImage }} style={styles.previewGalleryImage} resizeMode="cover" />
              : <View style={[styles.previewGalleryImage, styles.previewGalleryPlaceholder, { backgroundColor: primary }]}>
                <Ionicons name="image-outline" size={38} color="#ffffff" />
              </View>}
            <View style={styles.previewGalleryCopy}>
              <NativeText style={[styles.previewEyebrow, { color: primary }, typeface]}>{draft.store_name.trim() || (hasServices && !hasProducts ? 'OUR PRACTICE' : 'THE COLLECTION')}</NativeText>
              <NativeText style={[styles.previewGalleryHeadline, typeface]}>{headline}</NativeText>
              <NativeText style={[styles.previewDescription, typeface]}>{description}</NativeText>
              <View style={[styles.previewShopButton, { backgroundColor: primary }]}>
                <NativeText style={[styles.previewShopButtonText, typeface, { color: '#ffffff' }]}>{hasServices && !hasProducts ? draft.content.booking_cta?.trim() || 'Request appointment' : hasProducts ? 'Discover the collection' : 'Explore services'}</NativeText>
              </View>
            </View>
          </View>
        ) : (
          <View style={[
            styles.previewHero,
            isBold && styles.previewSpotlightHero,
            isMarket && styles.previewMarketHero,
            isHeritage && styles.previewHeritageHero,
            (draft.template_key === 'service_wellness') && styles.previewWellnessHero,
            isServicePractice && styles.previewPracticeHero,
            draft.template_key === 'combined_collective' && styles.previewCollectiveHero,
            isCombinedWorkshop && styles.previewWorkshopHero,
            { backgroundColor: isBold || isServicePractice ? '#172b29' : isHeritage ? '#e9dcc8' : draft.template_key === 'service_wellness' ? '#f2e9df' : isCombinedWorkshop ? '#e8eee8' : accent },
          ]}>
            <View style={[styles.previewHeroDecor, { backgroundColor: primary, opacity: isBold ? 0.32 : 0.08 }]} />
            <NativeText style={[styles.previewEyebrow, isBold && styles.previewBoldText, { color: isBold ? accent : primary }, typeface]}>
              {hasServices && !hasProducts ? (isServicePractice ? 'EXPERTISE, MADE ACCESSIBLE' : 'YOUR PRACTICE') : isBold ? 'JUST FOR YOU' : draft.store_name.trim() || 'YOUR STORE'}
            </NativeText>
            <NativeText style={[
              styles.previewHeadline,
              heroImage && styles.previewHeadlineWithImage,
              titleFont ? { fontFamily: titleFont } : null,
              isBold && styles.previewBoldText,
              !isBold && previewText,
            ]}>{headline}</NativeText>
            <NativeText style={[styles.previewDescription, heroImage && styles.previewDescriptionWithImage, isBold && styles.previewBoldText, !isBold && previewText, typeface]}>{description}</NativeText>
            <View style={[styles.previewShopButton, { backgroundColor: primary, borderRadius: draft.theme.button_shape === 'pill' ? 999 : draft.theme.button_shape === 'square' ? 2 : 10 }]}>
              <NativeText style={[styles.previewShopButtonText, { color: '#ffffff' }, typeface]}>{hasServices && !hasProducts ? draft.content.booking_cta?.trim() || 'Request appointment' : hasProducts ? (isBold ? 'Shop the edit' : 'Shop collection') : 'Explore services'}</NativeText>
            </View>
            {heroImage && <Image source={{ uri: heroImage }} style={[styles.previewHeroImage, (isBold || isMarket || isHeritage) && styles.previewSpotlightImage]} resizeMode="cover" />}
          </View>
        )}
        {hasProducts && (
          <View style={[styles.previewCollection, isBold && styles.previewSpotlightCollection, { backgroundColor: surface }]}>
            <NativeText style={[styles.previewEyebrow, { color: primary }, typeface]}>THE COLLECTION</NativeText>
            <NativeText style={[styles.previewCollectionTitle, previewText, titleFont ? { fontFamily: titleFont } : null]}>Shop our products</NativeText>
            {visibleProducts.length ? (
              <View style={[
                styles.previewProductGrid,
                draft.theme.product_layout === 'list' && styles.previewProductList,
                draft.theme.product_layout === 'editorial' && styles.previewEditorialGrid,
              ]}>
                {visibleProducts.map((product) => (
                  <View key={product.id} style={[
                    styles.previewProduct,
                    isEditorial && styles.previewEditorialProduct,
                    isBold && styles.previewSpotlightProduct,
                    draft.theme.product_layout === 'list' && styles.previewProductListItem,
                    draft.theme.product_layout === 'editorial' && styles.previewEditorialLayoutProduct,
                    draft.theme.card_style === 'elevated' && styles.previewElevatedProduct,
                    draft.theme.card_style === 'minimal' && styles.previewMinimalProduct,
                    { backgroundColor: isBold ? '#172b29' : surface, borderRadius: draft.theme.card_style === 'minimal' ? 0 : 14 },
                  ]}>
                    {product.image_url
                      ? <Image source={{ uri: product.image_url }} style={[styles.previewProductImage, isEditorial && styles.previewEditorialImage, isBold && styles.previewSpotlightProductImage, draft.theme.product_layout === 'list' && styles.previewListImage, draft.theme.product_layout === 'editorial' && styles.previewEditorialLayoutImage]} resizeMode="cover" />
                      : <View style={[styles.previewProductImage, styles.previewProductPlaceholder, { backgroundColor: accent }, isEditorial && styles.previewEditorialImage, isBold && styles.previewSpotlightProductImage, draft.theme.product_layout === 'list' && styles.previewListImage, draft.theme.product_layout === 'editorial' && styles.previewEditorialLayoutImage]}>
                        <Ionicons name="bag-outline" size={23} color={primary} />
                      </View>}
                    {!!product.category && <NativeText style={[styles.previewProductCategory, { color: isBold ? '#e5a450' : primary }, typeface]}>{product.category}</NativeText>}
                    <NativeText numberOfLines={2} style={[styles.previewProductName, isBold && styles.previewSpotlightText, !isBold && previewText, typeface]}>{product.name}</NativeText>
                    {!!product.description && <NativeText numberOfLines={2} style={[styles.previewProductDescription, isBold && styles.previewSpotlightSecondary, !isBold && previewText, !isBold && { opacity: 0.65 }, typeface]}>{product.description}</NativeText>}
                    <NativeText style={[styles.previewProductPrice, isBold && styles.previewSpotlightText, !isBold && previewText, typeface]}>{currencySymbol}{Number(product.base_price).toLocaleString('en-NG', { maximumFractionDigits: 2 })}</NativeText>
                  </View>
                ))}
              </View>
            ) : (
              <NativeText style={[styles.previewEmpty, typeface]}>Add products and stock to see them in your store.</NativeText>
            )}
          </View>
        )}
        {hasServices && (
          <View style={[styles.previewCollection, { backgroundColor: surface }]}>
            <NativeText style={[styles.previewEyebrow, { color: primary }, typeface]}>{isServiceStudio ? 'PERSONALIZED CARE' : 'APPOINTMENTS'}</NativeText>
            <NativeText style={[styles.previewCollectionTitle, previewText, titleFont ? { fontFamily: titleFont } : null]}>Services</NativeText>
            <NativeText style={[styles.previewDescription, previewText]}>{draft.content.services_intro?.trim() || 'Browse services and request an appointment that suits you.'}</NativeText>
            <View style={[styles.previewServiceList, serviceLayout === 'cards' && styles.previewServiceGrid]}>
              {visibleServices.map((service) => (
                <View key={service.id} style={[
                  styles.previewService,
                  serviceLayout === 'cards' && styles.previewServiceCard,
                  serviceLayout === 'editorial' && styles.previewServiceEditorial,
                  isServiceStudio && styles.previewServiceStudio,
                  { backgroundColor: isBold ? '#172b29' : surface, borderColor: accent },
                ]}>
                  <View style={[styles.previewServiceIcon, { backgroundColor: accent }]}><Ionicons name="calendar" size={18} color={primary} /></View>
                  <View style={{ flex: 1 }}>
                    <NativeText style={[styles.previewProductName, isBold && styles.previewSpotlightText, !isBold && previewText, typeface]}>{service.name}</NativeText>
                    <NativeText style={[styles.previewProductDescription, isBold && styles.previewSpotlightSecondary, !isBold && previewText, !isBold && { opacity: 0.65 }, typeface]}>{service.duration_minutes} min{service.description ? ` · ${service.description}` : ''}</NativeText>
                  </View>
                  <NativeText style={[styles.previewProductPrice, isBold && styles.previewSpotlightText, !isBold && previewText, typeface]}>{currencySymbol}{Number(service.price).toLocaleString('en-NG', { maximumFractionDigits: 2 })}</NativeText>
                </View>
              ))}
              {!visibleServices.length && <NativeText style={[styles.previewEmpty, typeface]}>Active services will appear here.</NativeText>}
            </View>
            <View style={[styles.previewShopButton, { backgroundColor: primary, borderRadius: draft.theme.button_shape === 'pill' ? 999 : draft.theme.button_shape === 'square' ? 2 : 10 }]}>
              <NativeText style={[styles.previewShopButtonText, { color: '#ffffff' }, typeface]}>{draft.content.booking_cta?.trim() || 'Request appointment'}</NativeText>
            </View>
            {!!draft.content.booking_policy?.trim() && <NativeText style={[styles.previewPageDetail, previewText]}>{draft.content.booking_policy.trim()}</NativeText>}
          </View>
        )}
        {!!draft.content.about?.trim() && (
          <View style={[styles.previewAbout, { backgroundColor: accent }]}>
            <NativeText style={[styles.previewEyebrow, { color: primary }, typeface]}>OUR STORY</NativeText>
            <NativeText style={[styles.previewCollectionTitle, previewText, titleFont ? { fontFamily: titleFont } : null]}>A little about us</NativeText>
            <NativeText style={[styles.previewAboutText, previewText, typeface]}>{draft.content.about.trim()}</NativeText>
            <View style={styles.previewAboutLink}>
              <NativeText style={[styles.previewPageDetail, { color: primary }, typeface]}>{hasServices && !hasProducts ? 'Care and expertise, centered around you' : hasServices ? 'Thoughtful goods and services, all in one place' : 'Thoughtfully chosen for everyday life'}</NativeText>
            </View>
          </View>
        )}
        {(draft.content.contact_intro || draft.content.contact_email || draft.content.contact_phone || draft.content.contact_address || draft.content.shipping_policy || draft.content.returns_policy || draft.content.privacy_policy || draft.content.terms || draft.content.booking_policy || draft.content.preparation_info) && (
          <View style={[styles.previewPages, { backgroundColor: accent }]}>
            <NativeText style={[styles.previewEyebrow, { color: primary }, typeface]}>CONTACT & INFORMATION</NativeText>
            <NativeText style={[styles.previewCollectionTitle, previewText, titleFont ? { fontFamily: titleFont } : null]}>Here to help</NativeText>
            {!!draft.content.contact_intro && <NativeText style={[styles.previewPageDetail, previewText, typeface]}>{draft.content.contact_intro}</NativeText>}
            <View style={styles.previewPageGrid}>
              {!!draft.content.contact_email && <View style={styles.previewPageCard}><Ionicons name="mail-outline" size={17} color={primary} /><NativeText style={[styles.previewPageDetail, previewText]}>Email · {draft.content.contact_email}</NativeText></View>}
              {!!draft.content.contact_phone && <View style={styles.previewPageCard}><Ionicons name="call-outline" size={17} color={primary} /><NativeText style={[styles.previewPageDetail, previewText]}>Phone · {draft.content.contact_phone}</NativeText></View>}
              {!!draft.content.contact_address && <View style={styles.previewPageCard}><Ionicons name="business-outline" size={17} color={primary} /><NativeText style={[styles.previewPageDetail, previewText]}>{hasServices && !hasProducts ? 'Service area' : 'Visit us'} · {draft.content.contact_address}</NativeText></View>}
            </View>
            {(draft.content.shipping_policy || draft.content.returns_policy || draft.content.privacy_policy || draft.content.terms || draft.content.booking_policy || draft.content.preparation_info) && <>
              <NativeText style={[styles.previewPageSubheading, previewText, typeface]}>Store information</NativeText>
              {!!draft.content.shipping_policy && <NativeText style={[styles.previewPageDetail, previewText]}>Shipping · {draft.content.shipping_policy}</NativeText>}
              {!!draft.content.returns_policy && <NativeText style={[styles.previewPageDetail, previewText]}>Returns · {draft.content.returns_policy}</NativeText>}
              {!!draft.content.booking_policy && <NativeText style={[styles.previewPageDetail, previewText]}>Appointments · {draft.content.booking_policy}</NativeText>}
              {!!draft.content.preparation_info && <NativeText style={[styles.previewPageDetail, previewText]}>Before your appointment · {draft.content.preparation_info}</NativeText>}
              {!!draft.content.privacy_policy && <NativeText style={[styles.previewPageDetail, previewText]}>Privacy · {draft.content.privacy_policy}</NativeText>}
              {!!draft.content.terms && <NativeText style={[styles.previewPageDetail, previewText]}>Terms · {draft.content.terms}</NativeText>}
            </>}
          </View>
        )}
        <NativeText style={[styles.previewFooter, typeface]}>{draft.store_name.trim() || 'My Store'} · Powered by Stallo</NativeText>
      </ScrollView>
    </SafeAreaView>
  );
}

function Field({ label, value, onChangeText, placeholder, multiline, autoCapitalize }: { label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; multiline?: boolean; autoCapitalize?: 'none' | 'sentences' }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.muted} autoCapitalize={autoCapitalize ?? 'sentences'} multiline={multiline} style={[styles.input, multiline && styles.multiline]} />
    </View>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.choice, selected && styles.choiceSelected]}>
      <Text style={[styles.choiceText, selected && styles.choiceTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function TemplateCard({
  template,
  selected,
  onPress,
}: {
  template: (typeof productTemplates)[number];
  selected: boolean;
  onPress: () => void;
}) {
  const icon: AppIconName = template.key === 'minimal'
    ? 'panels-outline'
    : template.key.startsWith('service_')
      ? 'calendar'
      : template.key === 'combined_collective' || template.key === 'service_portfolio' || template.key === 'editorial' || template.key === 'heritage'
      ? 'newspaper-outline'
      : template.key === 'market' ? 'store-outline' : 'megaphone-outline';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.templateCard, selected && styles.templateCardSelected]}
    >
      <View style={[
        styles.templateMock,
        template.key === 'minimal' && styles.templateMock_minimal,
        template.key === 'editorial' && styles.templateMock_editorial,
        template.key === 'bold' && styles.templateMock_bold,
        template.key === 'market' && styles.templateMock_market,
        template.key === 'heritage' && styles.templateMock_heritage,
        template.key === 'service_studio' && styles.templateMock_serviceStudio,
        template.key === 'service_portfolio' && styles.templateMock_servicePortfolio,
        template.key === 'service_appointments' && styles.templateMock_serviceAppointments,
        template.key === 'service_wellness' && styles.templateMock_serviceWellness,
        template.key === 'service_practice' && styles.templateMock_servicePractice,
        template.key === 'combined_collective' && styles.templateMock_combinedCollective,
        template.key === 'combined_workshop' && styles.templateMock_combinedWorkshop,
      ]}>
        <View style={styles.templateMockHeader}>
          <View style={[styles.templateMockMark, template.key === 'bold' && styles.templateMockMarkBold]} />
          <View style={styles.templateMockNav} />
        </View>
        {template.key === 'minimal' && (
          <>
            <View style={styles.templateStudioHero}>
              <View style={styles.templateStudioCopy}>
                <View style={styles.templateLineLarge} />
                <View style={styles.templateLineSmall} />
                <View style={styles.templateButtonMini} />
              </View>
              <View style={styles.templateStudioArt} />
            </View>
            <View style={styles.templateMockProducts}>
              <View style={styles.templateProductMini} />
              <View style={styles.templateProductMini} />
              <View style={styles.templateProductMini} />
            </View>
          </>
        )}
        {template.key === 'editorial' && (
          <>
            <View style={styles.templateGalleryPhoto} />
            <View style={styles.templateGalleryCopy}>
              <View style={styles.templateLineLarge} />
              <View style={styles.templateLineSmall} />
            </View>
            <View style={styles.templateMockProducts}>
              <View style={styles.templateProductMini} />
              <View style={styles.templateProductMini} />
              <View style={styles.templateProductMini} />
            </View>
          </>
        )}
        {template.key === 'bold' && (
          <>
            <View style={styles.templateSpotlightHero}>
              <View style={styles.templateSpotlightCopy}>
                <View style={styles.templateLineLarge} />
                <View style={styles.templateLineSmall} />
                <View style={styles.templateButtonMini} />
              </View>
              <View style={styles.templateSpotlightArt} />
            </View>
            <View style={styles.templateSpotlightProducts}>
              <View style={styles.templateSpotlightProduct} />
              <View style={styles.templateSpotlightProduct} />
            </View>
          </>
        )}
        {template.key === 'market' && (
          <>
            <View style={styles.templateMarketHero}>
              <View style={styles.templateMarketCopy}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /></View>
              <View style={styles.templateMarketArt} />
            </View>
            <View style={styles.templateMarketProducts}>
              <View style={styles.templateMarketProductsItem} /><View style={styles.templateMarketProductsItem} />
              <View style={styles.templateMarketProductsItem} /><View style={styles.templateMarketProductsItem} />
            </View>
          </>
        )}
        {template.key === 'heritage' && (
          <>
            <View style={styles.templateHeritageHero}>
              <View style={styles.templateHeritageCopy}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View>
              <View style={styles.templateHeritageArt} />
            </View>
            <View style={styles.templateHeritageProducts}>
              <View style={styles.templateHeritageProduct} /><View style={styles.templateHeritageProduct} /><View style={styles.templateHeritageProduct} />
            </View>
          </>
        )}
        {template.key === 'service_studio' && (
          <View style={styles.templateServiceStudio}>
            <View style={styles.templateServiceHero}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View>
            <View style={styles.templateServiceRows}><View style={styles.templateServiceRow} /><View style={styles.templateServiceRow} /><View style={styles.templateServiceRow} /></View>
          </View>
        )}
        {template.key === 'service_portfolio' && (
          <View style={styles.templateServicePortfolio}>
            <View style={styles.templateServicePhoto} />
            <View style={styles.templateServiceCopy}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View>
            <View style={styles.templateServiceRows}><View style={styles.templateServiceRow} /><View style={styles.templateServiceRow} /></View>
          </View>
        )}
        {template.key === 'service_appointments' && (
          <View style={styles.templateServiceAppointments}>
            <View style={styles.templateServiceAppointmentCopy}><View style={styles.templateServiceRowLight} /><View style={styles.templateServiceRowLight} /><View style={styles.templateServiceButton} /></View>
            <View style={styles.templateServiceSlots}><View style={styles.templateServiceSlot} /><View style={styles.templateServiceSlot} /><View style={styles.templateServiceSlot} /></View>
          </View>
        )}
        {template.key === 'service_wellness' && (
          <View style={styles.templateWellnessLayout}>
            <View style={styles.templateWellnessHero}><View style={styles.templateWellnessOrb} /><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View>
            <View style={styles.templateWellnessServices}><View /><View /><View /></View>
          </View>
        )}
        {template.key === 'service_practice' && (
          <View style={styles.templatePracticeLayout}>
            <View style={styles.templatePracticeHero}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View>
            <View style={styles.templatePracticeRows}><View /><View /><View /></View>
          </View>
        )}
        {template.key === 'combined_collective' && (
          <View style={styles.templateCollectiveLayout}>
            <View style={styles.templateCollectiveHero}><View style={styles.templateCollectiveImage} /><View style={styles.templateServiceCopy}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /></View></View>
            <View style={styles.templateCollectiveRows}><View /><View /><View /><View /></View>
          </View>
        )}
        {template.key === 'combined_workshop' && (
          <View style={styles.templateWorkshopLayout}>
            <View style={styles.templateWorkshopHero}><View style={styles.templateWorkshopArt} /><View style={styles.templateServiceCopy}><View style={styles.templateLineLarge} /><View style={styles.templateLineSmall} /><View style={styles.templateButtonMini} /></View></View>
            <View style={styles.templateWorkshopRows}><View /><View /><View /></View>
          </View>
        )}
      </View>
      <View style={styles.templateCardText}>
        <View style={styles.templateCardTitleRow}>
          <Text style={[styles.templateTitle, selected && styles.choiceTextSelected]}>{template.title}</Text>
          {selected
            ? <Ionicons name="checkmark-circle" size={17} color={colors.primary} />
            : <Ionicons name={icon} size={16} color={colors.muted} />}
        </View>
        <Text style={styles.templateCaption}>{template.caption}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  appBar: { height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.background },
  appBarBack: { width: 90, height: 36, flexDirection: 'row', alignItems: 'center', gap: 2, borderRadius: 12, backgroundColor: colors.primarySoft, paddingHorizontal: 8 },
  appBarBackText: { color: colors.text, fontSize: 15 },
  appBarTitle: { flex: 1, color: colors.text, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  appBarSide: { width: 90 },
  content: { padding: 18, paddingBottom: 40, gap: 14 },
  subtitle: { color: colors.muted, fontSize: 15 },
  previewButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 11, paddingHorizontal: 15, borderRadius: 12, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.accentSoft },
  previewButtonText: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  templateRow: { gap: 10, paddingRight: 18 },
  templateCard: { width: 232, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, borderRadius: 15, backgroundColor: colors.background },
  templateCardSelected: { borderWidth: 2, borderColor: colors.primary },
  templateMock: { height: 118, padding: 9, overflow: 'hidden' },
  templateMock_minimal: { backgroundColor: '#f4f3ef' },
  templateMock_bold: { backgroundColor: '#172b29' },
  templateMock_market: { backgroundColor: '#f2f4e9' },
  templateMock_heritage: { backgroundColor: '#f3e8d8' },
  templateMock_serviceStudio: { backgroundColor: '#eef3ed' },
  templateMock_servicePortfolio: { backgroundColor: '#f5eee7' },
  templateMock_serviceAppointments: { backgroundColor: '#172b29' },
  templateMock_serviceWellness: { backgroundColor: '#f2e9df' },
  templateMock_servicePractice: { backgroundColor: '#eaf0ee' },
  templateMock_combinedCollective: { backgroundColor: '#f5eee7' },
  templateMock_combinedWorkshop: { backgroundColor: '#e8eee8' },
  templateMockHeader: { height: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  templateMockMark: { width: 22, height: 4, borderRadius: 2, backgroundColor: '#00FEE0' },
  templateMockMarkBold: { backgroundColor: '#e5a450' },
  templateMockNav: { width: 22, height: 3, borderRadius: 2, backgroundColor: '#b8c2bf' },
  templateStudioHero: { height: 55, marginTop: 6, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 7, backgroundColor: '#e4eeea' },
  templateStudioCopy: { width: '52%', gap: 4 },
  templateLineLarge: { width: '85%', height: 6, borderRadius: 3, backgroundColor: '#30463f' },
  templateLineSmall: { width: '66%', height: 4, borderRadius: 2, backgroundColor: '#92a39c' },
  templateButtonMini: { width: 35, height: 7, borderRadius: 4, backgroundColor: '#00FEE0' },
  templateProductMini: { flex: 1, height: 20, borderRadius: 3, backgroundColor: '#d9e4df' },
  templateStudioArt: { width: 43, height: 43, borderRadius: 22, backgroundColor: '#bfd8ce' },
  templateMockProducts: { flexDirection: 'row', gap: 6, marginTop: 7 },
  templateGalleryPhoto: { height: 48, marginTop: 6, backgroundColor: '#bb8d63' },
  templateGalleryCopy: { gap: 4, marginTop: 5 },
  templateMock_editorial: { backgroundColor: '#f7f1e9' },
  templateSpotlightHero: { height: 61, marginTop: 5, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 6, backgroundColor: '#244c43' },
  templateSpotlightCopy: { width: '52%', gap: 4 },
  templateSpotlightArt: { width: 49, height: 49, borderRadius: 8, backgroundColor: '#de9e53' },
  templateSpotlightProducts: { flexDirection: 'row', gap: 6, marginTop: 6 },
  templateSpotlightProduct: { flex: 1, height: 18, borderRadius: 3, backgroundColor: '#36534c' },
  templateMarketHero: { height: 58, marginTop: 5, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#dce4c5' },
  templateMarketCopy: { width: '59%', gap: 5 },
  templateMarketArt: { width: 52, height: 46, borderRadius: 5, backgroundColor: '#9eaa67' },
  templateMarketProducts: { flexDirection: 'row', gap: 4, marginTop: 6 },
  templateMarketProductsItem: { flex: 1, height: 23, borderRadius: 3, backgroundColor: '#d8dcca' },
  templateHeritageHero: { height: 62, marginTop: 5, paddingLeft: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#e3d2bc' },
  templateHeritageCopy: { width: '55%', gap: 4 },
  templateHeritageArt: { width: 45, height: 57, borderTopLeftRadius: 25, borderTopRightRadius: 25, backgroundColor: '#b98f69' },
  templateHeritageProducts: { flexDirection: 'row', gap: 6, marginTop: 6 },
  templateHeritageProduct: { flex: 1, height: 17, backgroundColor: '#d2bda5' },
  templateServiceStudio: { marginTop: 5, flexDirection: 'row', gap: 7 },
  templateServiceHero: { flex: 1, justifyContent: 'center', gap: 5, padding: 8, backgroundColor: '#dce9df' },
  templateServiceRows: { flex: 1, justifyContent: 'space-around', gap: 4 },
  templateServiceRow: { height: 7, borderRadius: 4, backgroundColor: '#b2c4b5' },
  templateServiceRowLight: { width: '80%', height: 5, borderRadius: 3, backgroundColor: '#d4e0d8' },
  templateServiceButton: { width: 35, height: 7, borderRadius: 4, backgroundColor: '#e5a450' },
  templateServicePortfolio: { flexDirection: 'row', height: 94, gap: 8, marginTop: 5 },
  templateServicePhoto: { width: '43%', borderRadius: 4, backgroundColor: '#b89270' },
  templateServiceCopy: { flex: 1, justifyContent: 'center', gap: 5 },
  templateServiceAppointments: { flex: 1, flexDirection: 'row', gap: 9, marginTop: 7, padding: 8, backgroundColor: '#244c43' },
  templateServiceAppointmentCopy: { flex: 1, justifyContent: 'space-around' },
  templateServiceSlots: { width: '35%', justifyContent: 'space-around', padding: 6, borderRadius: 5, backgroundColor: '#e5eee6' },
  templateServiceSlot: { height: 7, borderRadius: 3, backgroundColor: '#c4d6c9' },
  templateWellnessLayout: { flex: 1, flexDirection: 'row', gap: 7, marginTop: 5 },
  templateWellnessHero: { flex: 1, justifyContent: 'center', gap: 5, padding: 8, overflow: 'hidden', borderRadius: 18, backgroundColor: '#e6d5c1' },
  templateWellnessOrb: { position: 'absolute', right: -9, top: -17, width: 61, height: 61, borderRadius: 31, backgroundColor: '#b7a58d' },
  templateWellnessServices: { flex: 1, justifyContent: 'space-around', gap: 4, padding: 5, borderRadius: 10, backgroundColor: '#fffaf4' },
  templatePracticeLayout: { flex: 1, flexDirection: 'row', gap: 7, marginTop: 5 },
  templatePracticeHero: { flex: 1, justifyContent: 'center', gap: 5, padding: 8, borderRadius: 5, backgroundColor: '#244c43' },
  templatePracticeRows: { flex: 1, justifyContent: 'space-around', gap: 4, padding: 6, borderRadius: 5, backgroundColor: '#d9e3dd' },
  templateCollectiveLayout: { flex: 1, marginTop: 5 },
  templateCollectiveHero: { height: 58, flexDirection: 'row', gap: 7, alignItems: 'center', padding: 6, backgroundColor: '#e7d8c8' },
  templateCollectiveImage: { width: 42, height: 46, borderRadius: 20, backgroundColor: '#af8062' },
  templateCollectiveRows: { flexDirection: 'row', gap: 5, marginTop: 6 },
  templateWorkshopLayout: { flex: 1, marginTop: 5 },
  templateWorkshopHero: { height: 61, flexDirection: 'row', alignItems: 'center', gap: 8, padding: 7, backgroundColor: '#dce7dc' },
  templateWorkshopArt: { width: 50, height: 48, borderRadius: 4, backgroundColor: '#89996d' },
  templateWorkshopRows: { flexDirection: 'row', gap: 5, marginTop: 6 },
  templateCardText: { gap: 2, paddingHorizontal: 11, paddingTop: 7, paddingBottom: 10 },
  templateCardTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  templateTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  templateCaption: { color: colors.muted, fontSize: 11, lineHeight: 15 },
  paletteRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  paletteChoice: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background },
  paletteChoiceSelected: { borderColor: colors.primary, backgroundColor: colors.accentSoft },
  paletteDot: { width: 16, height: 16, borderRadius: 8 },
  paletteLabel: { color: colors.text, fontSize: 12, fontWeight: '600' },
  bannerField: { gap: 8 },
  bannerPreview: { height: 130, position: 'relative', overflow: 'hidden', borderRadius: 12, backgroundColor: colors.backgroundSecondary },
  bannerImage: { width: '100%', height: '100%' },
  removeBanner: { position: 'absolute', top: 8, right: 8, width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: '#172b29cc' },
  imageButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primary, borderRadius: 12, backgroundColor: colors.accentSoft },
  imageButtonText: { color: colors.primary, fontSize: 13, fontWeight: '700' },
  card: { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: 18, padding: 16, gap: 12 },
  sectionTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  field: { gap: 6 },
  label: { color: colors.text, fontSize: 14, fontWeight: '600' },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 11, color: colors.text, backgroundColor: colors.background, fontSize: 15 },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  helper: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  url: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: colors.background },
  choiceSelected: { borderColor: colors.primary, backgroundColor: colors.accentSoft },
  choiceText: { color: colors.text, fontSize: 14 },
  choiceTextSelected: { color: colors.primary, fontWeight: '700' },
  storeTypeRow: { flexDirection: 'row', gap: 8 },
  storeTypeChoice: { flex: 1, minHeight: 84, justifyContent: 'center', gap: 4, padding: 11, borderWidth: 1, borderColor: colors.border, borderRadius: 13, backgroundColor: colors.background },
  storeTypeChoiceSelected: { borderColor: colors.primary, backgroundColor: colors.accentSoft },
  storeTypeTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  storeTypeDescription: { color: colors.muted, fontSize: 11, lineHeight: 15 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  optionText: { flex: 1, gap: 2 },
  domainBox: { borderRadius: 12, backgroundColor: colors.background, padding: 12, gap: 9 },
  orderCard: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, gap: 5 },
  orderHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  orderReference: { color: colors.text, fontSize: 14, fontWeight: '700' },
  orderStatus: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  orderDetail: { color: colors.secondaryText, fontSize: 13, lineHeight: 19 },
  orderTotal: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: 3 },
  domainToken: { color: colors.text, fontSize: 12, lineHeight: 18 },
  secondaryButton: { alignSelf: 'flex-start', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, backgroundColor: colors.accent },
  secondaryText: { color: colors.primary, fontWeight: '700' },
  publishRow: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14, backgroundColor: colors.card },
  saveButton: { borderRadius: 14, alignItems: 'center', padding: 15, backgroundColor: colors.primary },
  saveText: { color: colors.onPrimary, fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.55 },
  error: { color: colors.danger, fontSize: 14 },
  previewSafe: { flex: 1, backgroundColor: '#f5f6f5' },
  previewContent: { paddingBottom: 36 },
  previewToolbar: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18 },
  previewToolbarSide: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 },
  previewDoneText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  previewToolbarTitle: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  previewAnnouncement: { paddingVertical: 9, paddingHorizontal: 16, alignItems: 'center' },
  previewAnnouncementText: { color: '#ffffff', fontSize: 12, fontWeight: '600', textAlign: 'center' },
  previewStoreHeader: { minHeight: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, backgroundColor: '#ffffff' },
  previewNavigation: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 9, borderBottomWidth: 1, borderBottomColor: '#e7eae8' },
  previewNavigationText: { fontSize: 9, fontWeight: '600' },
  previewBrand: { flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1, marginRight: 12 },
  previewLogo: { width: 34, height: 34, borderRadius: 10 },
  previewLogoFallback: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  previewStoreName: { flexShrink: 1, color: '#1c2927', fontSize: 15, fontWeight: '700' },
  previewBag: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 17 },
  previewHero: { marginHorizontal: 12, marginTop: 10, paddingHorizontal: 20, paddingVertical: 26, borderRadius: 20, backgroundColor: '#E6FFF9', overflow: 'hidden' },
  previewMarketHero: { minHeight: 230, borderRadius: 4 },
  previewHeritageHero: { minHeight: 260, borderRadius: 2 },
  previewSpotlightHero: { minHeight: 270, justifyContent: 'center' },
  previewWellnessHero: { minHeight: 250, borderRadius: 28 },
  previewPracticeHero: { minHeight: 250, borderRadius: 9, justifyContent: 'center' },
  previewCollectiveHero: { minHeight: 250, borderRadius: 0 },
  previewWorkshopHero: { minHeight: 240, borderRadius: 8 },
  previewHeroImage: { position: 'absolute', right: 12, bottom: 12, width: 112, height: 112, borderRadius: 56, opacity: 0.9 },
  previewSpotlightImage: { width: 104, height: 138, right: 12, bottom: 12, borderRadius: 14, borderWidth: 2, borderColor: '#ffffff' },
  previewHeroDecor: { position: 'absolute', right: -54, bottom: -80, width: 180, height: 180, borderRadius: 90 },
  previewGalleryHero: { marginHorizontal: 12, marginTop: 10, overflow: 'hidden', borderRadius: 18 },
  previewGalleryImage: { width: '100%', height: 190 },
  previewGalleryPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  previewGalleryCopy: { paddingHorizontal: 20, paddingVertical: 23, backgroundColor: '#fbf8f2' },
  previewGalleryHeadline: { maxWidth: '90%', marginTop: 9, color: '#1c2927', fontSize: 34, fontWeight: '400', lineHeight: 39 },
  previewEyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  previewHeadline: { maxWidth: '90%', marginTop: 10, color: '#1c2927', fontSize: 32, fontWeight: '800', letterSpacing: -0.8, lineHeight: 37 },
  previewHeadlineWithImage: { maxWidth: '68%' },
  previewDescription: { maxWidth: '85%', marginTop: 9, color: '#586663', fontSize: 14, lineHeight: 21 },
  previewDescriptionWithImage: { maxWidth: '66%' },
  previewBoldText: { color: '#ffffff' },
  previewShopButton: { alignSelf: 'flex-start', marginTop: 18, paddingHorizontal: 15, paddingVertical: 11, borderRadius: 10 },
  previewShopButtonText: { fontSize: 12, fontWeight: '700' },
  previewCollection: { paddingHorizontal: 18, paddingTop: 27 },
  previewSpotlightCollection: { paddingTop: 28 },
  previewCollectionTitle: { marginTop: 5, marginBottom: 16, color: '#1c2927', fontSize: 23, fontWeight: '800' },
  previewProductGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  previewProductList: { flexDirection: 'column', flexWrap: 'nowrap' },
  previewProductListItem: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 10 },
  previewEditorialGrid: { justifyContent: 'space-between' },
  previewEditorialLayoutProduct: { width: '31%', padding: 0, borderWidth: 0 },
  previewEditorialLayoutImage: { height: 95, borderRadius: 2 },
  previewElevatedProduct: { borderWidth: 0, shadowColor: '#172b29', shadowOpacity: 0.1, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 3 },
  previewMinimalProduct: { borderWidth: 0, paddingHorizontal: 0 },
  previewProduct: { width: '48%', marginBottom: 18, padding: 9, borderRadius: 14, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e7eae8' },
  previewEditorialProduct: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent' },
  previewSpotlightProduct: { backgroundColor: '#172b29', borderColor: '#172b29', borderRadius: 8 },
  previewProductImage: { width: '100%', height: 122, borderRadius: 10 },
  previewListImage: { width: '34%', height: 92, borderRadius: 8 },
  previewEditorialImage: { height: 145, borderRadius: 0 },
  previewSpotlightProductImage: { height: 145, borderRadius: 4 },
  previewProductPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  previewProductCategory: { marginTop: 9, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  previewProductName: { minHeight: 34, marginTop: 4, color: '#1c2927', fontSize: 13, fontWeight: '700', lineHeight: 17 },
  previewProductDescription: { minHeight: 31, marginTop: 3, color: '#6d7b78', fontSize: 10, lineHeight: 15 },
  previewProductPrice: { marginTop: 7, color: '#1c2927', fontSize: 12, fontWeight: '700' },
  previewSpotlightText: { color: '#ffffff' },
  previewSpotlightSecondary: { color: '#b7c5c0' },
  previewEmpty: { paddingVertical: 20, color: '#6d7b78', fontSize: 13, lineHeight: 20 },
  previewServiceList: { gap: 9, paddingBottom: 8 },
  previewService: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderWidth: 1, borderRadius: 13 },
  previewServiceGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  previewServiceCard: { width: '48%', minHeight: 120, flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 },
  previewServiceEditorial: { borderWidth: 0, borderBottomWidth: 1, borderRadius: 0, paddingHorizontal: 0 },
  previewServiceStudio: { borderRadius: 7 },
  previewServiceIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  previewAbout: { marginHorizontal: 18, marginTop: 12, padding: 18, borderRadius: 16 },
  previewAboutText: { marginTop: 7, color: '#1c2927', fontSize: 15, lineHeight: 23 },
  previewAboutLink: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#ffffff80' },
  previewPages: { marginHorizontal: 18, marginTop: 12, padding: 18, borderRadius: 16, gap: 5 },
  previewPageGrid: { gap: 7, marginTop: 8 },
  previewPageCard: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 11, backgroundColor: '#ffffff80' },
  previewPageSubheading: { marginTop: 14, fontSize: 13, fontWeight: '700' },
  previewPageDetail: { marginTop: 6, fontSize: 11, lineHeight: 16 },
  previewFooter: { paddingTop: 22, color: '#6d7b78', fontSize: 11, textAlign: 'center' },
});
