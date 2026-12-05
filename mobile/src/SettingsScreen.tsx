import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { LoadingState } from './LoadingState';
import { PinKeypad } from './PinKeypad';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace, type PosDiscountMode } from './workspace';
import { friendlyErrorMessage } from './errorHandling';
import { loginPinStorageKey } from './security';
import { useThemePreference, type ThemePreference } from './ThemePreference';

type SettingsForm = {
  business_name: string;
  logo_url: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  vat_number: string;
  primary_color: string;
  sidebar_color: string;
  accent_color: string;
  border_radius: string;
  font_family: string;
  receipt_header: string;
  receipt_footer: string;
  show_logo_on_receipt: boolean;
  tax_label: string;
  tax_rate: string;
  max_checkout_discount_rate: string;
  pos_discount_mode: PosDiscountMode;
  currency: string;
  currency_symbol: string;
  locale: string;
  timezone: string;
  stock_healthy_threshold: string;
  stock_low_threshold: string;
  stock_danger_threshold: string;
  auto_send_email_receipt: boolean;
  auto_send_eod_report: boolean;
  sender_name: string;
  reply_to_email: string;
  auto_send_whatsapp_receipt: boolean;
  whatsapp_receipt_template: string;
  whatsapp_debt_template: string;
};

const emptyForm: SettingsForm = {
  business_name: '',
  logo_url: '',
  tagline: '',
  address: '',
  phone: '',
  email: '',
  vat_number: '',
  primary_color: '',
  sidebar_color: '',
  accent_color: '',
  border_radius: '',
  font_family: '',
  receipt_header: '',
  receipt_footer: '',
  show_logo_on_receipt: true,
  tax_label: 'VAT',
  tax_rate: '0',
  max_checkout_discount_rate: '0',
  pos_discount_mode: 'AMOUNT',
  currency: 'NGN',
  currency_symbol: '₦',
  locale: 'en-NG',
  timezone: 'Africa/Lagos',
  stock_healthy_threshold: '20',
  stock_low_threshold: '10',
  stock_danger_threshold: '5',
  auto_send_email_receipt: false,
  auto_send_eod_report: false,
  sender_name: '',
  reply_to_email: '',
  auto_send_whatsapp_receipt: false,
  whatsapp_receipt_template: '',
  whatsapp_debt_template: '',
};

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  multiline = false,
  editable = true,
  secureTextEntry = false,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  keyboardType?: 'default' | 'decimal-pad' | 'email-address' | 'phone-pad';
  multiline?: boolean;
  editable?: boolean;
  secureTextEntry?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        keyboardType={keyboardType}
        multiline={multiline}
        editable={editable}
        secureTextEntry={secureTextEntry}
        autoCapitalize={keyboardType === 'email-address' ? 'none' : 'sentences'}
        style={[styles.input, multiline && styles.multiline, !editable && styles.readOnly]}
      />
    </View>
  );
}

function Toggle({
  label,
  description,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  description?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleCopy}>
        <Text style={styles.securityTitle}>{label}</Text>
        {description ? <Text style={styles.sectionDescription}>{description}</Text> : null}
      </View>
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: value, disabled }}
        disabled={disabled}
        onPress={() => onChange(!value)}
        style={[styles.switch, value && styles.switchOn, disabled && styles.disabled]}
      >
        <View style={[styles.switchThumb, value && styles.switchThumbOn]} />
      </Pressable>
    </View>
  );
}

export default function SettingsScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const { preference, setPreference } = useThemePreference();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [organizationName, setOrganizationName] = useState('');
  const [originalOrganizationName, setOriginalOrganizationName] = useState('');
  const [role, setRole] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [form, setForm] = useState<SettingsForm>(emptyForm);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [apiKeyVerified, setApiKeyVerified] = useState(false);
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [loginPin, setLoginPin] = useState<string | null>(null);
  const [transactionPinConfigured, setTransactionPinConfigured] = useState(false);
  const [loginPinModalVisible, setLoginPinModalVisible] = useState(false);
  const [transactionPinModalVisible, setTransactionPinModalVisible] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      setRole(workspace.role);
      setOrganizationName(workspace.organizationName);
      setOriginalOrganizationName(workspace.organizationName);
      setLoginPin(await SecureStore.getItemAsync(loginPinStorageKey(user.id)));

      if (workspace.organizationId) {
        const [
          { data: settings, error: settingsError },
          { data: member, error: memberError },
          { data: canEditSettings, error: permissionError },
          { data: transactionPin, error: transactionPinError },
        ] = await Promise.all([
          supabase.from('organization_settings').select('*').eq('organization_id', workspace.organizationId).maybeSingle(),
          supabase.from('organization_members').select('display_name').eq('organization_id', workspace.organizationId).eq('user_id', user.id).maybeSingle(),
          supabase.rpc('has_org_permission', {
            _user_id: user.id,
            _organization_id: workspace.organizationId,
            _area: 'settings',
            _action: 'edit',
          }),
          supabase.rpc('wallet_has_transaction_pin'),
        ]);
        if (settingsError) throw settingsError;
        if (memberError) throw memberError;
        if (permissionError) throw permissionError;
        if (transactionPinError) throw transactionPinError;

        const current = settings as Record<string, unknown> | null;
        setForm({
          business_name: String(current?.business_name ?? workspace.organizationName),
          logo_url: String(current?.logo_url ?? ''),
          tagline: String(current?.tagline ?? ''),
          address: String(current?.address ?? ''),
          phone: String(current?.phone ?? ''),
          email: String(current?.email ?? ''),
          vat_number: String(current?.vat_number ?? ''),
          primary_color: String(current?.primary_color ?? ''),
          sidebar_color: String(current?.sidebar_color ?? ''),
          accent_color: String(current?.accent_color ?? ''),
          border_radius: String(current?.border_radius ?? ''),
          font_family: String(current?.font_family ?? ''),
          receipt_header: String(current?.receipt_header ?? ''),
          receipt_footer: String(current?.receipt_footer ?? ''),
          show_logo_on_receipt: current?.show_logo_on_receipt !== false,
          tax_label: String(current?.tax_label ?? 'VAT'),
          tax_rate: String(current?.tax_rate ?? 0),
          max_checkout_discount_rate: String(current?.max_checkout_discount_rate ?? 0),
          pos_discount_mode: current?.pos_discount_mode === 'PERCENT' ? 'PERCENT' : 'AMOUNT',
          currency: String(current?.currency ?? 'NGN'),
          currency_symbol: String(current?.currency_symbol ?? '₦'),
          locale: String(current?.locale ?? 'en-NG'),
          timezone: String(current?.timezone ?? 'Africa/Lagos'),
          stock_healthy_threshold: String(current?.stock_healthy_threshold ?? 20),
          stock_low_threshold: String(current?.stock_low_threshold ?? 10),
          stock_danger_threshold: String(current?.stock_danger_threshold ?? 5),
          auto_send_email_receipt: current?.auto_send_email_receipt === true,
          auto_send_eod_report: current?.auto_send_eod_report === true,
          sender_name: String(current?.sender_name ?? ''),
          reply_to_email: String(current?.reply_to_email ?? ''),
          auto_send_whatsapp_receipt: current?.auto_send_whatsapp_receipt === true,
          whatsapp_receipt_template: String(current?.whatsapp_receipt_template ?? ''),
          whatsapp_debt_template: String(current?.whatsapp_debt_template ?? ''),
        });
        setDisplayName(String(member?.display_name ?? ''));
        setCanEdit(canEditSettings === true);
        setApiKeyConfigured(Boolean(current?.resend_api_key));
        setApiKeyVerified(current?.resend_api_key_verified === true);
        setTransactionPinConfigured(transactionPin === true);
      } else {
        setForm(emptyForm);
        setCanEdit(false);
      }
    } catch (error) {
      console.error('Could not load native settings:', error);
      Alert.alert('Could not load settings', friendlyErrorMessage(error, 'We couldn’t load your workspace settings. Pull down to try again.'));
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const chooseBusinessPhoto = async () => {
    if (!organizationId || !canEdit || uploadingLogo) return;
    setUploadingLogo(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) throw new Error('Allow photo library access to choose a business logo.');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
      });
      if (result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      const response = await fetch(asset.uri);
      if (!response.ok) throw new Error('The selected photo could not be read.');
      const imageData = await response.arrayBuffer();
      const requestedExtension = asset.fileName?.split('.').pop()?.toLowerCase() || asset.mimeType?.split('/').pop()?.toLowerCase() || 'jpg';
      const extension = /^[a-z0-9]+$/.test(requestedExtension) ? requestedExtension : 'jpg';
      const contentType = asset.mimeType || 'image/jpeg';
      const path = `${organizationId}/business-logo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
      const { error } = await supabase.storage.from('branding').upload(path, imageData, { contentType, upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from('branding').getPublicUrl(path);
      set('logo_url', data.publicUrl);
      Alert.alert('Photo uploaded', 'Save workspace settings to apply this business photo.');
    } catch (error) {
      console.error('Could not upload business profile photo:', error);
      Alert.alert('Could not upload photo', friendlyErrorMessage(error, 'The business photo could not be uploaded.'));
    } finally {
      setUploadingLogo(false);
    }
  };

  const saveSettings = async () => {
    if (!organizationId || !canEdit) {
      Alert.alert('Permission required', 'You don’t have permission to edit workspace settings.');
      return;
    }
    if (!form.business_name.trim()) {
      Alert.alert('Business name required', 'Enter a business display name before saving.');
      return;
    }
    const taxRate = Number(form.tax_rate);
    const discountRate = Number(form.max_checkout_discount_rate);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100 || !Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100) {
      Alert.alert('Check percentage values', 'Tax and provider discount rates must be between 0 and 100.');
      return;
    }
    const thresholds = [form.stock_healthy_threshold, form.stock_low_threshold, form.stock_danger_threshold].map(Number);
    if (thresholds.some((value) => !Number.isInteger(value) || value < 0)) {
      Alert.alert('Check stock thresholds', 'Stock thresholds must be non-negative whole numbers.');
      return;
    }
    setSaving(true);
    try {
      const { error: settingsError } = await supabase.from('organization_settings').upsert({
        organization_id: organizationId,
        ...form,
        business_name: form.business_name.trim(),
        logo_url: form.logo_url.trim() || null,
        currency: form.currency.trim().toUpperCase(),
        tax_rate: taxRate,
        max_checkout_discount_rate: discountRate,
        stock_healthy_threshold: thresholds[0],
        stock_low_threshold: thresholds[1],
        stock_danger_threshold: thresholds[2],
      }, { onConflict: 'organization_id' });
      if (settingsError) throw settingsError;

      if (organizationName.trim() !== originalOrganizationName.trim()) {
        const { error: orgError } = await supabase.from('organizations')
          .update({ name: organizationName.trim() })
          .eq('id', organizationId);
        if (orgError) {
          Alert.alert('Settings saved partially', `Business settings were saved, but the workspace name could not be updated: ${friendlyErrorMessage(orgError, 'Please try again.')}`);
          return;
        }
        setOriginalOrganizationName(organizationName.trim());
      }
      Alert.alert('Saved', 'Business, receipt, locale, stock, and messaging settings were updated.');
    } catch (error) {
      console.error('Could not save native settings:', error);
      Alert.alert('Could not save settings', friendlyErrorMessage(error, 'We couldn’t save your settings. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const saveApiKey = async () => {
    if (!organizationId || !canEdit || !apiKeyInput.trim()) {
      Alert.alert('API key required', 'Paste an API key before saving it.');
      return;
    }
    setApiKeyBusy(true);
    try {
      const { error } = await supabase.from('organization_settings')
        .update({ resend_api_key: apiKeyInput.trim(), resend_api_key_verified: false })
        .eq('organization_id', organizationId);
      if (error) throw error;
      setApiKeyInput('');
      setApiKeyConfigured(true);
      setApiKeyVerified(false);
      Alert.alert('Saved', 'The key is stored securely and is not shown again.');
    } catch (error) {
      console.error('Could not save email provider key:', error);
      Alert.alert('Could not save key', friendlyErrorMessage(error, 'The email provider key could not be saved.'));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const verifyApiKey = async () => {
    if (!organizationId || !canEdit) return;
    setApiKeyBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('verify-resend', { body: { organizationId } });
      if (error) throw error;
      if (data?.verified !== true) throw new Error(data?.error || 'The provider could not verify this key.');
      setApiKeyVerified(true);
      Alert.alert('Verified', 'Your email provider key is valid.');
    } catch (error) {
      console.error('Could not verify email provider key:', error);
      Alert.alert('Verification failed', friendlyErrorMessage(error, 'The key could not be verified.'));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const removeApiKey = async () => {
    if (!organizationId || !canEdit) return;
    setApiKeyBusy(true);
    try {
      const { error } = await supabase.from('organization_settings')
        .update({ resend_api_key: null, resend_api_key_verified: false })
        .eq('organization_id', organizationId);
      if (error) throw error;
      setApiKeyConfigured(false);
      setApiKeyVerified(false);
      setApiKeyInput('');
    } catch (error) {
      console.error('Could not remove email provider key:', error);
      Alert.alert('Could not remove key', friendlyErrorMessage(error, 'The email provider key could not be removed.'));
    } finally {
      setApiKeyBusy(false);
    }
  };

  const saveDisplayName = async () => {
    if (!user || !organizationId) return;
    try {
      const { error } = await supabase.from('organization_members')
        .update({ display_name: displayName.trim() || null })
        .eq('organization_id', organizationId)
        .eq('user_id', user.id);
      if (error) throw error;
      Alert.alert('Saved', 'Your display name was updated.');
    } catch (error) {
      console.error('Could not update display name:', error);
      Alert.alert('Could not save display name', friendlyErrorMessage(error, 'Please try again.'));
    }
  };

  const requestDeletion = async () => {
    if (!organizationId || role !== 'owner' || deleteConfirmation.trim() !== organizationName.trim()) {
      Alert.alert('Confirmation required', 'Only an owner can request deletion, and the workspace name must match exactly.');
      return;
    }
    setDeleting(true);
    try {
      const { error } = await supabase.functions.invoke('request-delete-organization', {
        method: 'POST',
        body: { organization_id: organizationId },
      });
      if (error) throw error;
      setDeleteConfirmation('');
      Alert.alert('Request sent', 'A confirmation email has been sent to the organization owners.');
    } catch (error) {
      console.error('Could not request organization deletion:', error);
      Alert.alert('Could not request deletion', friendlyErrorMessage(error, 'The deletion request could not be sent.'));
    } finally {
      setDeleting(false);
    }
  };

  const savePreference = async (value: ThemePreference) => {
    try {
      await setPreference(value);
    } catch (error) {
      Alert.alert('Could not save appearance', friendlyErrorMessage(error, 'Your appearance preference could not be saved.'));
    }
  };

  const verifyTransactionPin = async (pin: string) => {
    if (!organizationId) return false;
    const { data, error } = await supabase.functions.invoke('wallet', {
      body: { action: 'verify-pin', organization_id: organizationId, transaction_pin: pin },
    });
    if (error) throw error;
    return data?.valid === true;
  };

  if (loading) {
    return (
      <SafeAreaView edges={['top']} style={styles.safe}>
        <View style={styles.header}>
          <AppBackButton disabled={loading} onPress={() => router.back()} style={styles.back} />
          <Text style={styles.title}>Settings</Text>
        </View>
        <View style={styles.loadingContent}>
          <LoadingState label="Loading workspace settings" variant="settings" />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} style={styles.back} />
        <Text style={styles.title}>Settings</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.hero}>
          <View style={[styles.heroIcon, { backgroundColor: iconTileColors.background(colors.brandSurfaceSecondary) }]}><Ionicons name="business-outline" size={24} color={iconTileColors.foreground(colors.brandText)} /></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroTitle}>Workspace settings</Text>
            <Text style={styles.sectionDescription}>Business identity, checkout, receipts, and security.</Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Business profile</Text>
          <View style={styles.photoRow}>
            {form.logo_url
              ? <Image accessibilityLabel="Business profile photo" source={{ uri: form.logo_url }} style={styles.businessPhoto} />
              : <View style={[styles.photoPlaceholder, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="business-outline" size={26} color={iconTileColors.foreground(colors.primaryForeground)} /></View>}
            <View style={styles.photoDetails}>
              <Text style={styles.securityTitle}>Business profile photo</Text>
              <Text style={styles.sectionDescription}>Used to identify your business and optionally appear on receipts.</Text>
              <View style={styles.actionRow}>
                <ActionButton title={uploadingLogo ? 'Uploading…' : form.logo_url ? 'Change photo' : 'Add photo'} onPress={() => void chooseBusinessPhoto()} disabled={!canEdit || uploadingLogo} />
                {form.logo_url && <ActionButton title="Remove" onPress={() => Alert.alert('Remove business photo?', 'Save settings after removing the photo to apply this change.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Remove', style: 'destructive', onPress: () => set('logo_url', '') },
                ])} disabled={!canEdit || uploadingLogo} danger />}
              </View>
            </View>
          </View>
          <Field label="Workspace name" value={organizationName} onChangeText={setOrganizationName} editable={canEdit} />
          <Field label="Business display name" value={form.business_name} onChangeText={(value) => set('business_name', value)} editable={canEdit} />
          <Field label="Tagline" value={form.tagline} onChangeText={(value) => set('tagline', value)} editable={canEdit} />
          <Field label="Business address" value={form.address} onChangeText={(value) => set('address', value)} editable={canEdit} />
          <Field label="Business phone" value={form.phone} onChangeText={(value) => set('phone', value)} keyboardType="phone-pad" editable={canEdit} />
          <Field label="Business email" value={form.email} onChangeText={(value) => set('email', value)} keyboardType="email-address" editable={canEdit} />
          <Field label="VAT number" value={form.vat_number} onChangeText={(value) => set('vat_number', value)} editable={canEdit} />
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Checkout and receipts</Text>
          <Field label="Tax label (VAT or TAX)" value={form.tax_label} onChangeText={(value) => set('tax_label', value)} editable={canEdit} />
          <Field label="Tax rate (%)" value={form.tax_rate} onChangeText={(value) => set('tax_rate', value)} keyboardType="decimal-pad" editable={canEdit} />
          <Field label="Maximum provider checkout discount (%)" value={form.max_checkout_discount_rate} onChangeText={(value) => set('max_checkout_discount_rate', value)} keyboardType="decimal-pad" editable={canEdit} />
          <Toggle label="Use percentage-based POS discounts" description="When enabled, the Sell screen discount is a percentage of the subtotal. Turn it off to enter a fixed amount." value={form.pos_discount_mode === 'PERCENT'} onChange={(value) => set('pos_discount_mode', value ? 'PERCENT' : 'AMOUNT')} disabled={!canEdit} />
          <Toggle label="Show business logo on receipts" value={form.show_logo_on_receipt} onChange={(value) => set('show_logo_on_receipt', value)} disabled={!canEdit} />
          <Field label="Receipt header" value={form.receipt_header} onChangeText={(value) => set('receipt_header', value)} multiline editable={canEdit} />
          <Field label="Receipt footer" value={form.receipt_footer} onChangeText={(value) => set('receipt_footer', value)} multiline editable={canEdit} />
          <Field label="WhatsApp receipt template" value={form.whatsapp_receipt_template} onChangeText={(value) => set('whatsapp_receipt_template', value)} multiline editable={canEdit} />
          <Field label="WhatsApp debt reminder template" value={form.whatsapp_debt_template} onChangeText={(value) => set('whatsapp_debt_template', value)} multiline editable={canEdit} />
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Locale and stock</Text>
          <Field label="Currency code" value={form.currency} onChangeText={(value) => set('currency', value)} placeholder="NGN" editable={canEdit} />
          <Field label="Currency symbol" value={form.currency_symbol} onChangeText={(value) => set('currency_symbol', value)} editable={canEdit} />
          <Field label="Locale" value={form.locale} onChangeText={(value) => set('locale', value)} placeholder="en-NG" editable={canEdit} />
          <Field label="Timezone" value={form.timezone} onChangeText={(value) => set('timezone', value)} placeholder="Africa/Lagos" editable={canEdit} />
          <Field label="Healthy stock threshold" value={form.stock_healthy_threshold} onChangeText={(value) => set('stock_healthy_threshold', value)} keyboardType="decimal-pad" editable={canEdit} />
          <Field label="Low stock threshold" value={form.stock_low_threshold} onChangeText={(value) => set('stock_low_threshold', value)} keyboardType="decimal-pad" editable={canEdit} />
          <Field label="Danger stock threshold" value={form.stock_danger_threshold} onChangeText={(value) => set('stock_danger_threshold', value)} keyboardType="decimal-pad" editable={canEdit} />
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Messaging</Text>
          <Toggle label="Email receipts" description="Send receipts using the configured email provider." value={form.auto_send_email_receipt} onChange={(value) => set('auto_send_email_receipt', value)} disabled={!canEdit} />
          <Toggle label="Email end-of-day reports" description="Send the report when a cash session closes." value={form.auto_send_eod_report} onChange={(value) => set('auto_send_eod_report', value)} disabled={!canEdit} />
          <Toggle label="WhatsApp receipts" value={form.auto_send_whatsapp_receipt} onChange={(value) => set('auto_send_whatsapp_receipt', value)} disabled={!canEdit} />
          <Field label="Sender name" value={form.sender_name} onChangeText={(value) => set('sender_name', value)} editable={canEdit} />
          <Field label="Reply-to email" value={form.reply_to_email} onChangeText={(value) => set('reply_to_email', value)} keyboardType="email-address" editable={canEdit} />
          <View style={styles.keyPanel}>
            <Text style={styles.securityTitle}>Resend API key · {apiKeyVerified ? 'Verified' : apiKeyConfigured ? 'Configured, not verified' : 'Not configured'}</Text>
            <Text style={styles.sectionDescription}>A saved key is never displayed. Paste a replacement to update it.</Text>
            <Field label="New API key" value={apiKeyInput} onChangeText={setApiKeyInput} placeholder="re_…" secureTextEntry editable={canEdit} />
            <View style={styles.actionRow}>
              <ActionButton title="Save key" onPress={() => void saveApiKey()} disabled={!canEdit || apiKeyBusy || !apiKeyInput.trim()} />
              <ActionButton title="Verify" onPress={() => void verifyApiKey()} disabled={!canEdit || apiKeyBusy || !apiKeyConfigured} secondary />
              {apiKeyConfigured && <ActionButton title="Remove" onPress={() => void removeApiKey()} disabled={!canEdit || apiKeyBusy} danger />}
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Appearance</Text>
          <Text style={styles.sectionDescription}>System follows this device’s current appearance.</Text>
          <View style={styles.preferenceChoices}>
            {(['light', 'dark', 'system'] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: preference === value }}
                onPress={() => void savePreference(value)}
                style={[styles.preferenceOption, preference === value && styles.preferenceOptionActive]}
              >
                <Text style={[styles.preferenceText, preference === value && styles.preferenceTextActive]}>{value[0].toUpperCase() + value.slice(1)}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Security</Text>
          <View style={styles.securityRow}>
            <View style={{ flex: 1 }}><Text style={styles.securityTitle}>Login PIN</Text><Text style={styles.sectionDescription}>Six-digit device unlock code</Text></View>
            <ActionButton title={loginPin ? 'Change' : 'Set up'} onPress={() => setLoginPinModalVisible(true)} />
          </View>
          <View style={styles.divider} />
          <View style={styles.securityRow}>
            <View style={{ flex: 1 }}><Text style={styles.securityTitle}>Transaction PIN</Text><Text style={styles.sectionDescription}>Four digits to authorize wallet purchases</Text></View>
            <ActionButton title={transactionPinConfigured ? 'Change' : 'Set up'} onPress={() => setTransactionPinModalVisible(true)} disabled={!organizationId} />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Account</Text>
          <Field label="Your display name" value={displayName} onChangeText={setDisplayName} />
          <ActionButton title="Save display name" onPress={() => void saveDisplayName()} />
          <View style={styles.divider} />
          <Text style={styles.dangerTitle}>Danger zone</Text>
          <Text style={styles.sectionDescription}>Request organization deletion. Owners receive a confirmation email; this does not immediately delete your data.</Text>
          <Field label={`Type “${organizationName}” to confirm`} value={deleteConfirmation} onChangeText={setDeleteConfirmation} editable={role === 'owner'} />
          <ActionButton
            title={deleting ? 'Sending request…' : 'Request organization deletion'}
            onPress={() => void requestDeletion()}
            disabled={role !== 'owner' || deleting || deleteConfirmation.trim() !== organizationName.trim()}
            danger
          />
        </View>

        {!canEdit && organizationId ? <Text style={styles.permissionNote}>You have read-only access to workspace settings.</Text> : null}
        {canEdit ? <ActionButton title={saving ? 'Saving…' : 'Save workspace settings'} onPress={() => void saveSettings()} disabled={saving} prominent /> : null}
      </ScrollView>

      <PinKeypad
        mode={loginPin ? 'change' : 'setup'}
        confirmNewPin={false}
        title={loginPin ? 'Enter current login PIN' : 'Create login PIN'}
        description="This PIN unlocks Stallo on this device."
        variant="modal"
        visible={loginPinModalVisible}
        onVerify={async (pin) => pin === loginPin}
        onSet={async (pin) => {
          if (!user) throw new Error('You must be signed in to change your login PIN.');
          await SecureStore.setItemAsync(loginPinStorageKey(user.id), pin);
          setLoginPin(pin);
        }}
        onComplete={() => setLoginPinModalVisible(false)}
        onCancel={() => setLoginPinModalVisible(false)}
      />
      <PinKeypad
        mode={transactionPinConfigured ? 'change' : 'setup'}
        pinLength={4}
        title={transactionPinConfigured ? 'Enter current transaction PIN' : 'Create transaction PIN'}
        description="Your four-digit PIN is securely verified for wallet purchases."
        variant="modal"
        visible={transactionPinModalVisible}
        onVerify={verifyTransactionPin}
        onSet={async (pin, currentPin) => {
          const { data, error } = await supabase.rpc('wallet_set_transaction_pin', { _pin: pin, _current_pin: currentPin ?? null });
          if (error) throw error;
          if (data !== true) throw new Error('Transaction PIN change was not authorized.');
          setTransactionPinConfigured(true);
        }}
        onComplete={() => setTransactionPinModalVisible(false)}
        onCancel={() => setTransactionPinModalVisible(false)}
      />
    </SafeAreaView>
  );
}

function ActionButton({
  title,
  onPress,
  disabled = false,
  secondary = false,
  danger = false,
  prominent = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
  danger?: boolean;
  prominent?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.actionButton,
        prominent && styles.prominentButton,
        secondary && styles.secondaryButton,
        danger && styles.dangerButton,
        disabled && styles.disabled,
      ]}
    >
      <Text style={[styles.actionText, prominent && styles.prominentText, danger && styles.dangerText]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { height: 58, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center' },
  back: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginRight: 8, backgroundColor: colors.primarySoft },
  title: { fontSize: 21, fontWeight: '700', color: colors.text },
  loadingContent: { flex: 1, paddingHorizontal: 16, paddingTop: 16 },
  content: { padding: 16, gap: 14, paddingBottom: 44 },
  hero: { minHeight: 88, borderRadius: 18, backgroundColor: colors.brandSurface, padding: 15, flexDirection: 'row', alignItems: 'center' },
  heroIcon: { width: 46, height: 46, borderRadius: 15, backgroundColor: colors.brandSurfaceSecondary, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  heroTitle: { fontSize: 16, fontWeight: '700', color: colors.brandText },
  card: { backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 7 },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 5 },
  businessPhoto: { width: 82, height: 82, borderRadius: 18, backgroundColor: colors.backgroundSecondary },
  photoPlaceholder: { width: 82, height: 82, borderRadius: 18, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  photoDetails: { flex: 1, alignItems: 'flex-start' },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 3 },
  sectionDescription: { fontSize: 11, lineHeight: 16, color: colors.muted, marginTop: 3 },
  field: { gap: 5, marginTop: 5 },
  label: { fontSize: 12, fontWeight: '600', color: colors.text },
  input: { minHeight: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: colors.text },
  multiline: { minHeight: 82, textAlignVertical: 'top' },
  readOnly: { opacity: 0.65 },
  toggleRow: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  toggleCopy: { flex: 1 },
  switch: { width: 48, height: 28, padding: 3, borderRadius: 15, backgroundColor: colors.border, justifyContent: 'center' },
  switchOn: { backgroundColor: colors.primary },
  switchThumb: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#ffffff' },
  switchThumbOn: { alignSelf: 'flex-end' },
  preferenceChoices: { flexDirection: 'row', gap: 8, marginTop: 11 },
  preferenceOption: { flex: 1, minHeight: 42, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, alignItems: 'center', justifyContent: 'center' },
  preferenceOptionActive: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  preferenceText: { fontSize: 12, fontWeight: '600', color: colors.muted },
  preferenceTextActive: { color: colors.primaryForeground },
  securityRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12 },
  securityTitle: { fontSize: 13, fontWeight: '600', color: colors.text },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: 4 },
  keyPanel: { padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.backgroundSecondary, marginTop: 7 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  actionButton: { minHeight: 40, paddingHorizontal: 13, borderRadius: 11, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', marginTop: 6 },
  secondaryButton: { backgroundColor: colors.backgroundSecondary, borderWidth: 1, borderColor: colors.border },
  dangerButton: { backgroundColor: colors.dangerSoft },
  prominentButton: { minHeight: 52, borderRadius: 14, backgroundColor: colors.primary, alignSelf: 'stretch' },
  actionText: { fontSize: 12, fontWeight: '700', color: colors.primaryForeground },
  prominentText: { fontSize: 14, color: colors.onPrimary },
  dangerText: { color: colors.danger },
  dangerTitle: { fontSize: 13, fontWeight: '700', color: colors.danger },
  disabled: { opacity: 0.45 },
  permissionNote: { fontSize: 12, textAlign: 'center', color: colors.muted, paddingHorizontal: 12 },
});
