import React, { useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { AppBackButton, AppIcon as Ionicons } from './AppIcon';
import { AppText as Text, AppTextInput as TextInput } from './Typography';
import { colors, useIconTileColors } from './theme';
import { supabase } from './supabase';
import { useAuth } from './auth';
import { getNativeWorkspace } from './workspace';
import { hasNativePermission } from './access';
import { friendlyErrorMessage } from './errorHandling';

type FieldKey = 'sku' | 'name' | 'image_url' | 'category' | 'variation' | 'cost_price' | 'base_price' | 'initial_stock';
type Mapping = Partial<Record<FieldKey, string>>;
type ProductDraft = {
  sku: string;
  name: string;
  image_url: string | null;
  category: string | null;
  variation: string | null;
  cost_price: number;
  base_price: number;
  initial_stock: number;
};
type Validation = { ready: number; duplicates: string[]; existing: string[]; missing: number; invalid: number };
type CsvData = { headers: string[]; rows: Record<string, string>[] };

const fields: Array<{ key: FieldKey; label: string; required?: boolean }> = [
  { key: 'sku', label: 'SKU' },
  { key: 'name', label: 'Name', required: true },
  { key: 'image_url', label: 'Product image URL' },
  { key: 'category', label: 'Category' },
  { key: 'variation', label: 'Variation (size / color)' },
  { key: 'cost_price', label: 'Cost price' },
  { key: 'base_price', label: 'Sales price' },
  { key: 'initial_stock', label: 'Initial stock' },
];
const maxFileBytes = 10 * 1024 * 1024;
const productChunkSize = 50;

function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim())) table.push(row);
      row = [];
      if (character === '\r' && text[index + 1] === '\n') index += 1;
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error('The CSV has an unclosed quoted field. Correct the file and select it again.');
  row.push(cell);
  if (row.some((value) => value.trim())) table.push(row);
  return table;
}

function makeSku(name: string, brand: string) {
  const slug = (value: string, max: number) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, max);
  const brandSlug = slug(brand, 4) || 'SKU';
  const nameSlug = slug(name, 8) || 'ITEM';
  const randomPart = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
  return `${brandSlug}-${nameSlug}-${randomPart}`;
}

function parseNumber(value: string | undefined, rowNumber: number, label: string, integer = false) {
  if (!value?.trim()) return 0;
  const cleaned = value.trim().replace(/[,\s$₦£€]/g, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0 || (integer && !Number.isInteger(parsed)) || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-8) {
    throw new Error(`Row ${rowNumber}: ${label} must be a non-negative ${integer ? 'whole number' : 'amount with up to two decimal places'}.`);
  }
  return parsed;
}

function autoMapping(headers: string[]): Mapping {
  const normalized: Record<string, string> = {};
  for (const header of headers) normalized[header.toLowerCase().replace(/[^a-z0-9]/g, '')] = header;
  const mapping: Mapping = {};
  for (const field of fields) {
    const candidates = field.key === 'name'
      ? ['name', 'productname']
      : field.key === 'base_price'
        ? ['baseprice', 'salesprice', 'price']
        : field.key === 'cost_price'
          ? ['costprice', 'cost']
          : field.key === 'initial_stock'
            ? ['initialstock', 'stock', 'quantity', 'currentstock']
            : [field.key.replace(/_/g, '')];
    const match = candidates.find((candidate) => normalized[candidate]);
    if (match) mapping[field.key] = normalized[match];
  }
  return mapping;
}

export default function ImporterScreen() {
  const iconTileColors = useIconTileColors();
  const { user } = useAuth();
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [brand, setBrand] = useState('');
  const [branch, setBranch] = useState('Main');
  const [branches, setBranches] = useState<string[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [generatedSkus, setGeneratedSkus] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Mapping>({});
  const [validation, setValidation] = useState<Validation | null>(null);
  const [fileName, setFileName] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [mappingField, setMappingField] = useState<FieldKey | null>(null);
  const [settingsReady, setSettingsReady] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!user) return;
    setLoadingWorkspace(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      setOrganizationId(workspace.organizationId);
      if (!workspace.organizationId) {
        setCanCreate(false);
        setSettingsReady(false);
        return;
      }
      const [permission, settingsResult, branchResult] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'products', 'create'),
        supabase.from('organization_settings').select('business_name,address,phone,email').eq('organization_id', workspace.organizationId).maybeSingle(),
        supabase.from('branches').select('name').eq('organization_id', workspace.organizationId).order('name'),
      ]);
      if (settingsResult.error) throw settingsResult.error;
      if (branchResult.error) throw branchResult.error;
      setCanCreate(permission);
      const settings = settingsResult.data;
      const businessName = settings?.business_name ?? workspace.organizationName;
      setBrand(businessName);
      setSettingsReady(Boolean(businessName && settings?.address && settings?.phone && settings?.email && workspace.organizationName));
      const availableBranches = ((branchResult.data ?? []) as Array<{ name: string }>).map((item) => item.name);
      setBranches(availableBranches);
      setBranch((current) => current === 'Main' ? availableBranches[0] ?? 'Main' : current);
    } catch (error) {
      console.error('Could not load importer workspace:', error);
      Alert.alert('Could not load importer', friendlyErrorMessage(error, 'We couldn’t load workspace settings.'));
    } finally {
      setLoadingWorkspace(false);
    }
  }, [user?.id]);

  React.useEffect(() => { void loadWorkspace(); }, [loadWorkspace]);

  const clearImport = () => {
    setHeaders([]);
    setRows([]);
    setGeneratedSkus([]);
    setMapping({});
    setValidation(null);
    setFileName('');
    setErrorMessage('');
  };

  const selectFile = async () => {
    setErrorMessage('');
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const file = result.assets[0];
      if (!file.name.toLowerCase().endsWith('.csv')) {
        setErrorMessage('Choose a CSV file to continue.');
        return;
      }
      if (file.size !== undefined && file.size > maxFileBytes) {
        setErrorMessage('This file is larger than 10 MB. Split it into smaller CSV files and try again.');
        return;
      }
      if (!settingsReady) {
        Alert.alert('Complete business information first', 'Add your business name, address, phone, and email in Settings before importing products.', [
          { text: 'Not now', style: 'cancel' },
          { text: 'Open settings', onPress: () => router.push('/workspace/settings') },
        ]);
        return;
      }
      setBusy(true);
      const contents = await FileSystem.readAsStringAsync(file.uri);
      if (new Blob([contents]).size > maxFileBytes) throw new Error('This file is larger than 10 MB. Split it into smaller CSV files and try again.');
      const table = parseCsv(contents);
      const fileHeaders = table.shift()?.map((header) => header.trim()) ?? [];
      if (!fileHeaders.length || fileHeaders.some((header) => !header)) throw new Error('The CSV needs a header row with a name for every column.');
      if (new Set(fileHeaders.map((header) => header.toLowerCase())).size !== fileHeaders.length) throw new Error('The CSV contains duplicate column names. Rename the duplicate headers and try again.');
      if (!table.length) throw new Error('No product rows were found below the headers.');
      const parsedRows = table.map((values) => Object.fromEntries(fileHeaders.map((header, index) => [header, values[index] ?? ''])));
      const auto = autoMapping(fileHeaders);
      setHeaders(fileHeaders);
      setRows(parsedRows);
      setGeneratedSkus(parsedRows.map((row) => makeSku(row[auto.name ?? ''] ?? 'ITEM', brand)));
      setMapping(auto);
      setFileName(file.name);
      setValidation(null);
    } catch (error) {
      console.error('Could not read product CSV:', error);
      setErrorMessage(friendlyErrorMessage(error, 'The CSV could not be read. Check the file and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const downloadTemplate = async () => {
    const csv = 'sku,name,image_url,category,variation,cost_price,base_price,initial_stock\n,SAMPLE-PRODUCT,,General,,0,0,0\n';
    try {
      if (!FileSystem.cacheDirectory) throw new Error('The device file cache is unavailable.');
      const uri = `${FileSystem.cacheDirectory}stallo-product-import-template.csv`;
      await FileSystem.writeAsStringAsync(uri, csv);
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is not available on this device.');
      await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: 'Product import template' });
    } catch (error) {
      console.error('Could not share product import template:', error);
      Alert.alert('Could not share template', friendlyErrorMessage(error, 'The CSV template could not be shared.'));
    }
  };

  const effectiveSku = (row: Record<string, string>, index: number) => {
    const mappedSku = mapping.sku ? row[mapping.sku]?.trim() : '';
    return mappedSku || generatedSkus[index] || makeSku(row[mapping.name ? row[mapping.name] : ''] || 'ITEM', brand);
  };

  const validate = async () => {
    if (!organizationId || !canCreate) {
      Alert.alert('Permission required', 'You don’t have permission to import products.');
      return;
    }
    if (!mapping.name) {
      Alert.alert('Map the name field', 'Choose the CSV column that contains product names before validating.');
      return;
    }
    setBusy(true);
    setValidation(null);
    try {
      const seen = new Set<string>();
      const duplicateSet = new Set<string>();
      let missing = 0;
      let invalid = 0;
      const skus = rows.map((row, index) => {
        if (!row[mapping.name!]?.trim()) {
          missing += 1;
          return '';
        }
        try {
          parseNumber(mapping.cost_price ? row[mapping.cost_price] : '', index + 2, 'Cost price');
          parseNumber(mapping.base_price ? row[mapping.base_price] : '', index + 2, 'Sales price');
          parseNumber(mapping.initial_stock ? row[mapping.initial_stock] : '', index + 2, 'Initial stock', true);
        } catch {
          invalid += 1;
        }
        const sku = effectiveSku(row, index);
        if (seen.has(sku)) duplicateSet.add(sku);
        seen.add(sku);
        return sku;
      });
      const skuList = [...seen];
      const existing = new Set<string>();
      for (let index = 0; index < skuList.length; index += 100) {
        const { data, error } = await supabase.from('products').select('sku')
          .eq('organization_id', organizationId)
          .in('sku', skuList.slice(index, index + 100));
        if (error) throw error;
        for (const product of data ?? []) if (product.sku) existing.add(product.sku);
      }
      const ready = skus.filter((sku) => sku && !duplicateSet.has(sku) && !existing.has(sku)).length;
      setValidation({ ready, duplicates: [...duplicateSet], existing: [...existing], missing, invalid });
    } catch (error) {
      console.error('Could not validate product CSV:', error);
      Alert.alert('Could not validate CSV', friendlyErrorMessage(error, 'We couldn’t check products against your catalogue.'));
    } finally {
      setBusy(false);
    }
  };

  const runImport = async () => {
    if (!organizationId || !validation || !mapping.name || !canCreate) return;
    if (validation.invalid > 0) {
      Alert.alert('Fix invalid values', 'Correct invalid price or stock values in the CSV before importing.');
      return;
    }
    setBusy(true);
    const duplicateSet = new Set(validation.duplicates);
    const existingSet = new Set(validation.existing);
    const seen = new Set<string>();
    let insertedCount = 0;
    let skippedConflictCount = 0;
    try {
      const prepared: ProductDraft[] = rows.flatMap((row, index) => {
        const name = row[mapping.name!]?.trim() ?? '';
        if (!name) return [];
        const sku = effectiveSku(row, index);
        if (duplicateSet.has(sku) || existingSet.has(sku) || seen.has(sku)) return [];
        seen.add(sku);
        return [{
          sku,
          name,
          image_url: mapping.image_url ? row[mapping.image_url]?.trim() || null : null,
          category: mapping.category ? row[mapping.category]?.trim() || null : null,
          variation: mapping.variation ? row[mapping.variation]?.trim() || null : null,
          cost_price: parseNumber(mapping.cost_price ? row[mapping.cost_price] : '', index + 2, 'Cost price'),
          base_price: parseNumber(mapping.base_price ? row[mapping.base_price] : '', index + 2, 'Sales price'),
          initial_stock: parseNumber(mapping.initial_stock ? row[mapping.initial_stock] : '', index + 2, 'Initial stock', true),
        }];
      });
      if (!prepared.length) throw new Error('There are no new products to import. All rows are duplicates or missing a name.');
      for (let index = 0; index < prepared.length; index += 100) {
        const { data, error } = await supabase.from('products').select('sku').eq('organization_id', organizationId)
          .in('sku', prepared.slice(index, index + 100).map((product) => product.sku));
        if (error) throw error;
        for (const product of data ?? []) if (product.sku) existingSet.add(product.sku);
      }
      const insertable = prepared.filter((product) => !existingSet.has(product.sku));
      skippedConflictCount = prepared.length - insertable.length;
      if (!insertable.length) throw new Error('All products now exist in the catalogue. Nothing was imported.');

      for (let index = 0; index < insertable.length; index += productChunkSize) {
        const batch = insertable.slice(index, index + productChunkSize);
        const { data, error } = await supabase.from('products').insert(batch.map(({ initial_stock: _stock, ...product }) => ({
          ...product,
          organization_id: organizationId,
        }))).select('id,sku');
        if (error) throw new Error(`Import stopped after ${insertedCount} products: ${error.message}`);
        const inserted = data ?? [];
        insertedCount += inserted.length;
        const bySku = new Map(inserted.map((product) => [product.sku, product.id]));
        const inventoryRows = batch.flatMap((product) => {
          const productId = bySku.get(product.sku);
          return productId ? [{ product_id: productId, current_stock: product.initial_stock, branch_name: branch, organization_id: organizationId }] : [];
        });
        if (inventoryRows.length) {
          const { error: inventoryError } = await supabase.from('inventory').insert(inventoryRows);
          if (inventoryError) throw new Error(`${insertedCount} products were created, but inventory setup failed: ${inventoryError.message}`);
        }
      }
      const { error: logError } = await supabase.from('sync_logs').insert({
        source: 'csv_import',
        operation: 'bulk_insert_products',
        status: 'SUCCESS',
        payload: { inserted: insertedCount, skipped: validation.duplicates.length + validation.existing.length + skippedConflictCount, inventory_branch: branch },
        organization_id: organizationId,
      });
      if (logError) console.error('Products imported, but sync activity logging failed:', logError);
      clearImport();
      Alert.alert(
        'Import complete',
        `${insertedCount} product${insertedCount === 1 ? '' : 's'} imported${skippedConflictCount ? `; ${skippedConflictCount} conflicting SKU${skippedConflictCount === 1 ? '' : 's'} skipped` : ''}.${logError ? ' The activity log could not be written.' : ''}`,
        [{ text: 'Continue importing', style: 'cancel' }, { text: 'View catalogue', onPress: () => router.replace('/(tabs)/products') }],
      );
    } catch (error) {
      console.error('Could not import product CSV:', error);
      if (insertedCount > 0) {
        const { error: logError } = await supabase.from('sync_logs').insert({
          source: 'csv_import',
          operation: 'bulk_insert_products',
          status: 'FAILED',
          error_message: error instanceof Error ? error.message : 'Import failed after partial completion.',
          payload: { inserted: insertedCount, skipped: validation.duplicates.length + validation.existing.length, inventory_branch: branch },
          organization_id: organizationId,
        });
        if (logError) console.error('Could not record partial import failure:', logError);
      }
      Alert.alert(insertedCount ? 'Import partially completed' : 'Import failed', friendlyErrorMessage(error, 'The products could not be imported.'));
    } finally {
      setBusy(false);
    }
  };

  const fieldMapping = mappingField ? fields.find((field) => field.key === mappingField) : null;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <AppBackButton accessibilityLabel="Go back from importer" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/products')} style={styles.back} iconSize={20} label="Back" labelStyle={styles.backText} />
        <Text style={styles.title}>Smart importer</Text>
        <Text style={styles.subtitle}>Upload a product CSV, map columns, validate duplicates, and import stock safely.</Text>
        <View style={styles.steps}>
          <Step number="1" title="Choose CSV" done={headers.length > 0} />
          <Step number="2" title="Map & validate" done={Boolean(validation)} />
          <Step number="3" title="Review & import" done={false} />
        </View>
        {loadingWorkspace ? <Text style={styles.muted}>Loading workspace…</Text> : !canCreate ? <View style={styles.notice}><Text style={styles.noticeText}>You need product creation access to import products.</Text></View> : null}
        {!headers.length ? <>
          <View style={styles.uploadCard}>
            <View style={[styles.uploadIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="document-text" size={26} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
            <Text style={styles.uploadTitle}>Choose a CSV file</Text>
            <Text style={styles.muted}>First row must contain column headers. Maximum size: 10 MB.</Text>
            <Pressable disabled={busy || loadingWorkspace || !canCreate} onPress={() => void selectFile()} style={[styles.primaryButton, (busy || loadingWorkspace || !canCreate) && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Reading file…' : 'Select CSV'}</Text></Pressable>
            <Pressable onPress={() => void downloadTemplate()} style={styles.templateButton}><Text style={styles.templateText}>Share import template</Text></Pressable>
            {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
          </View>
        </> : <>
          <View style={styles.fileCard}>
            <View style={styles.flex}><Text style={styles.fileName}>{fileName}</Text><Text style={styles.muted}>{rows.length} rows · {headers.length} columns · stock branch: {branch}</Text></View>
            <Pressable disabled={busy} onPress={clearImport}><Text style={styles.linkText}>Choose another</Text></Pressable>
          </View>
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Match your columns</Text>
            <Text style={styles.muted}>Check automatic matches and map the required product name.</Text>
            {fields.map((field) => (
              <Pressable key={field.key} onPress={() => setMappingField(field.key)} style={styles.mappingRow}>
                <View style={styles.flex}><Text style={styles.formLabel}>{field.label}{field.required ? ' *' : ''}</Text><Text style={styles.mappedValue}>{mapping[field.key] ?? 'Not mapped'}</Text></View>
                <Ionicons name="chevron-down" size={17} color={colors.muted} />
              </Pressable>
            ))}
            <Text style={styles.formLabel}>Initial stock branch</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choices}>
              {[...branches, ...(branches.length ? [] : ['Main'])].map((name) => <Pressable key={name} onPress={() => setBranch(name)} style={[styles.choice, branch === name && styles.choiceSelected]}><Text style={[styles.choiceText, branch === name && styles.choiceTextSelected]}>{name}</Text></Pressable>)}
            </ScrollView>
            <View style={styles.actions}>
              <Pressable disabled={busy} onPress={() => void validate()} style={[styles.secondaryButton, busy && styles.disabled]}><Text style={styles.secondaryText}>{busy ? 'Checking…' : validation ? 'Validate again' : 'Validate file'}</Text></Pressable>
              <Pressable disabled={busy || !validation || validation.ready === 0 || validation.invalid > 0} onPress={() => void runImport()} style={[styles.primaryButton, (busy || !validation || validation.ready === 0 || validation.invalid > 0) && styles.disabled]}><Text style={styles.primaryText}>{busy ? 'Importing…' : `Import ${validation?.ready ?? 0}`}</Text></Pressable>
            </View>
          </View>
          {validation && <View style={styles.card}>
            <Text style={styles.sectionTitle}>Validation summary</Text>
            <View style={styles.validationGrid}>
              <ValidationMetric label="Ready to import" value={validation.ready} tone="success" />
              <ValidationMetric label="Duplicate in file" value={validation.duplicates.length} tone="warning" />
              <ValidationMetric label="Already in catalogue" value={validation.existing.length} tone="neutral" />
              <ValidationMetric label="Missing names" value={validation.missing} tone="warning" />
              <ValidationMetric label="Invalid values" value={validation.invalid} tone={validation.invalid ? 'danger' : 'neutral'} />
            </View>
            {validation.invalid > 0 ? <Text style={styles.error}>Correct invalid price or stock values in the CSV before importing.</Text> : null}
          </View>}
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Preview · first 10 rows</Text>
            {rows.slice(0, 10).map((row, index) => <View key={index} style={styles.previewRow}><Text style={styles.previewName}>{row[mapping.name ?? ''] || '(missing name)'}</Text><Text style={styles.muted}>{mapping.sku ? row[mapping.sku] || generatedSkus[index] : generatedSkus[index]} · {mapping.base_price ? row[mapping.base_price] || '0' : '0'} · stock {mapping.initial_stock ? row[mapping.initial_stock] || '0' : '0'}</Text></View>)}
          </View>
        </>}
      </ScrollView>
      <Modal visible={Boolean(mappingField)} transparent animationType="slide" onRequestClose={() => setMappingField(null)}>
        <View style={styles.overlay}>
          <View style={styles.mappingModal}>
            <Text style={styles.modalTitle}>Map {fieldMapping?.label ?? 'field'}</Text>
            <FlatList
              data={[{ header: '', label: 'Not mapped' }, ...headers.map((header) => ({ header, label: header }))]}
              keyExtractor={(item) => item.header || '__none'}
              renderItem={({ item }) => <Pressable onPress={() => {
                if (!mappingField) return;
                setMapping((current) => ({ ...current, [mappingField]: item.header || undefined }));
                setValidation(null);
                setMappingField(null);
              }} style={styles.headerOption}><Text style={styles.headerOptionText}>{item.label}</Text>{mappingField && mapping[mappingField] === item.header ? <Ionicons name="checkmark" size={18} color={colors.primaryForeground} /> : null}</Pressable>}
            />
            <Pressable onPress={() => setMappingField(null)} style={styles.cancelButton}><Text style={styles.cancelText}>Close</Text></Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Step({ number, title, done }: { number: string; title: string; done: boolean }) {
  return <View style={[styles.step, done && styles.stepDone]}><Text style={[styles.stepNumber, done && styles.stepNumberDone]}>{done ? '✓' : number}</Text><Text style={styles.stepTitle}>{title}</Text></View>;
}

function ValidationMetric({ label, value, tone }: { label: string; value: number; tone: 'success' | 'warning' | 'neutral' | 'danger' }) {
  const color = tone === 'success' ? colors.success : tone === 'warning' ? colors.warning : tone === 'danger' ? colors.danger : colors.text;
  return <View style={styles.validationMetric}><Text style={[styles.metricValue, { color }]}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, paddingBottom: 38, gap: 12 },
  back: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, marginBottom: 12, borderRadius: 12, backgroundColor: colors.primarySoft, paddingHorizontal: 10, paddingVertical: 7 },
  backText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  title: { color: colors.text, fontSize: 25, fontWeight: '800' },
  subtitle: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 4 },
  steps: { gap: 7, marginVertical: 5 },
  step: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.card },
  stepDone: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  stepNumber: { width: 25, height: 25, textAlign: 'center', textAlignVertical: 'center', overflow: 'hidden', borderRadius: 9, backgroundColor: colors.backgroundSecondary, color: colors.muted, fontSize: 12, fontWeight: '700' },
  stepNumberDone: { color: colors.onPrimary, backgroundColor: colors.primary },
  stepTitle: { color: colors.text, fontSize: 12, fontWeight: '600' },
  uploadCard: { alignItems: 'center', gap: 10, padding: 23, borderRadius: 18, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primaryBorder, backgroundColor: colors.card },
  uploadIcon: { width: 54, height: 54, borderRadius: 16, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  uploadTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  primaryButton: { minHeight: 43, flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, paddingHorizontal: 13, backgroundColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  secondaryButton: { minHeight: 43, flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 11, paddingHorizontal: 13, borderWidth: 1, borderColor: colors.border },
  secondaryText: { color: colors.text, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  templateButton: { padding: 7 },
  templateText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
  disabled: { opacity: 0.5 },
  error: { color: colors.danger, fontSize: 11, lineHeight: 16, textAlign: 'center', marginTop: 4 },
  notice: { borderRadius: 12, backgroundColor: colors.warningSoft, padding: 12 },
  noticeText: { color: colors.text, fontSize: 12 },
  fileCard: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 13, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  flex: { flex: 1 },
  fileName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  linkText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  card: { padding: 13, gap: 9, borderRadius: 15, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  sectionTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  mappingRow: { minHeight: 49, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  formLabel: { color: colors.text, fontSize: 11, fontWeight: '700' },
  mappedValue: { color: colors.primaryForeground, fontSize: 11, marginTop: 3 },
  choices: { gap: 7, paddingVertical: 5 },
  choice: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  choiceSelected: { backgroundColor: colors.primary },
  choiceText: { color: colors.muted, fontSize: 11 },
  choiceTextSelected: { color: colors.onPrimary, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 3 },
  validationGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  validationMetric: { minWidth: '47%', flex: 1, padding: 10, borderRadius: 11, backgroundColor: colors.backgroundSecondary },
  metricValue: { fontSize: 19, fontWeight: '800' },
  metricLabel: { color: colors.muted, fontSize: 10, marginTop: 3 },
  previewRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  previewName: { color: colors.text, fontSize: 12, fontWeight: '600' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.55)' },
  mappingModal: { maxHeight: '75%', padding: 18, gap: 10, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: colors.card },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
  headerOption: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 7 },
  headerOptionText: { color: colors.text, fontSize: 13 },
  cancelButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.backgroundSecondary },
  cancelText: { color: colors.text, fontSize: 12, fontWeight: '700' },
});
