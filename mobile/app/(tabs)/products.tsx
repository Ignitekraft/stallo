import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { AppBackButton, AppIcon as Ionicons } from '../../src/AppIcon';
import { supabase } from '../../src/supabase';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace } from '../../src/workspace';
import { colors, useIconTileColors } from '../../src/theme';
import { LoadingState } from '../../src/LoadingState';
import { AppText as Text, AppTextInput as TextInput } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';
import { hasNativePermission } from '../../src/access';
import { shareCsv } from '../../src/shareCsv';
import * as ImagePicker from 'expo-image-picker';

type Inventory = { current_stock: number; reorder_point: number; branch_name: string };
type Product = {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  brand: string | null;
  category: string | null;
  variation: string | null;
  image_url: string | null;
  base_price: number;
  cost_price: number;
  inventory: Inventory[];
};
type CatalogService = {
  id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  price: number;
  active: boolean;
};
type CatalogView = 'products' | 'services' | 'all';
type CatalogEntry = { kind: 'product'; item: Product } | { kind: 'service'; item: CatalogService };

const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase().replace(/\b([a-z0-9])/g, (char) => char.toUpperCase());
const slug = (value: string, maxLength: number) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, maxLength);
const generateSku = (name: string, businessName: string) => {
  const brand = slug(businessName, 4) || 'SKU';
  const product = slug(name, 8) || 'ITEM';
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${brand}-${product}-${random}`;
};

export default function ProductsScreen() {
  const iconTileColors = useIconTileColors();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const { user } = useAuth();
  const [rows, setRows] = useState<Product[]>([]);
  const [serviceRows, setServiceRows] = useState<CatalogService[]>([]);
  const [catalogView, setCatalogView] = useState<CatalogView>('products');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [branchName, setBranchName] = useState('__ALL__');
  const [currency, setCurrency] = useState('₦');
  const [businessName, setBusinessName] = useState('Stallo');
  const [adding, setAdding] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [sku, setSku] = useState('');
  const [skuTouched, setSkuTouched] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState('');
  const [variation, setVariation] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [price, setPrice] = useState('0');
  const [cost, setCost] = useState('0');
  const [reorderPoint, setReorderPoint] = useState('0');
  const [initialStock, setInitialStock] = useState('0');
  const [canCreate, setCanCreate] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [canViewProducts, setCanViewProducts] = useState(false);
  const [canViewServices, setCanViewServices] = useState(false);
  const loadRequest = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    if (!user?.id) {
      setRows([]);
      setServiceRows([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setLoading(true);
    try {
      const workspace = await getNativeWorkspace(user.id);
      if (requestId !== loadRequest.current) return;
      setOrganizationId(workspace.organizationId);
      setBranchName(workspace.branchName);
      setCurrency(workspace.currency);
      setBusinessName(workspace.organizationName);
      if (!workspace.organizationId) {
        setRows([]);
        setServiceRows([]);
        setCanViewProducts(false);
        setCanViewServices(false);
        setCanCreate(false);
        setCanEdit(false);
        setCanDelete(false);
        return;
      }
      const [productsViewAllowed, servicesViewAllowed, createAllowed, editAllowed, deleteAllowed] = await Promise.all([
        hasNativePermission(user.id, workspace.organizationId, 'products', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'services', 'view'),
        hasNativePermission(user.id, workspace.organizationId, 'products', 'create'),
        hasNativePermission(user.id, workspace.organizationId, 'products', 'edit'),
        hasNativePermission(user.id, workspace.organizationId, 'products', 'delete'),
      ]);
      if (requestId !== loadRequest.current) return;
      setCanViewProducts(productsViewAllowed);
      setCanViewServices(servicesViewAllowed);
      setCanCreate(createAllowed);
      setCanEdit(editAllowed);
      setCanDelete(deleteAllowed);
      if (!productsViewAllowed) setCatalogView(servicesViewAllowed ? 'services' : 'products');
      else if (!servicesViewAllowed) setCatalogView('products');
      const [products, services] = await Promise.all([
        (async () => {
          if (!productsViewAllowed) return [];
          const allProducts: Product[] = [];
          for (let offset = 0; ; offset += 1000) {
            const { data, error } = await supabase.from('products')
              .select('id,name,sku,barcode,brand,category,variation,image_url,base_price,cost_price,inventory(current_stock,reorder_point,branch_name)')
              .eq('organization_id', workspace.organizationId)
              .order('name')
              .range(offset, offset + 999);
            if (error) throw error;
            const page = (data ?? []) as Product[];
            allProducts.push(...page);
            if (page.length < 1000) break;
          }
          return allProducts;
        })(),
        (async () => {
          if (!servicesViewAllowed) return [];
          const allServices: CatalogService[] = [];
          for (let offset = 0; ; offset += 1000) {
            const { data, error } = await supabase.from('services')
              .select('id,name,description,duration_minutes,price,active')
              .eq('organization_id', workspace.organizationId)
              .order('name')
              .range(offset, offset + 999);
            if (error) throw error;
            const page = (data ?? []) as CatalogService[];
            allServices.push(...page);
            if (page.length < 1000) break;
          }
          return allServices;
        })(),
      ]);
      if (requestId !== loadRequest.current) return;
      setRows(products);
      setServiceRows(services);
    } catch (error) {
      if (requestId !== loadRequest.current) return;
      console.error('Could not load product catalog:', error);
      Alert.alert('Could not load catalog', friendlyErrorMessage(error, 'We couldn’t load products. Pull down to try again.'));
    } finally {
      if (requestId === loadRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [user?.id]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { loadRequest.current += 1; };
  }, [load]));

  useEffect(() => {
    if (!adding || skuTouched) return;
    setSku(name.trim() ? generateSku(name, businessName) : '');
  }, [adding, businessName, name, skuTouched]);

  const categories = useMemo(() => [...new Set(rows.map((row) => row.category?.trim()).filter((value): value is string => Boolean(value)))].sort(), [rows]);
  const stockCount = (product: Product) => {
    const inventory = product.inventory ?? [];
    if (branchName === '__ALL__') return inventory.reduce((sum, item) => sum + Number(item.current_stock || 0), 0);
    return Number(inventory.find((item) => item.branch_name === branchName)?.current_stock || 0);
  };
  const filtered = rows.filter((row) => {
    const matchesSearch = `${row.name} ${row.sku ?? ''} ${row.barcode ?? ''} ${row.brand ?? ''} ${row.category ?? ''} ${row.variation ?? ''}`.toLowerCase().includes(query.trim().toLowerCase());
    const matchesCategory = selectedCategory === 'all' || (row.category?.trim() || 'Uncategorized') === selectedCategory;
    const selectedInventory = branchName === '__ALL__'
      ? row.inventory ?? []
      : (row.inventory ?? []).filter((item) => item.branch_name === branchName);
    const stock = stockCount(row);
    const reorderPoint = selectedInventory.reduce((sum, item) => sum + Number(item.reorder_point || 0), 0);
    const matchesStock = stockFilter === 'all'
      || (stockFilter === 'out' ? stock <= 0 : stock > 0 && reorderPoint > 0 && stock <= reorderPoint);
    return matchesSearch && matchesCategory && matchesStock;
  });
  const filteredServices = serviceRows.filter((service) => `${service.name} ${service.description ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const catalogEntries: CatalogEntry[] = catalogView === 'products'
    ? filtered.map((item) => ({ kind: 'product', item }))
    : catalogView === 'services'
      ? filteredServices.map((item) => ({ kind: 'service', item }))
      : [
        ...filtered.map((item): CatalogEntry => ({ kind: 'product', item })),
        ...filteredServices.map((item): CatalogEntry => ({ kind: 'service', item })),
      ].sort((a, b) => a.item.name.localeCompare(b.item.name));
  const formatAmount = (value: number) => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const catalogTabs = [
    ...(canViewProducts ? [{ key: 'products' as const, label: `Products · ${rows.length}` }] : []),
    ...(canViewServices ? [{ key: 'services' as const, label: `Services · ${serviceRows.length}` }] : []),
    ...(canViewProducts && canViewServices ? [{ key: 'all' as const, label: `All · ${rows.length + serviceRows.length}` }] : []),
  ];

  const exportProducts = async () => {
    try {
      await shareCsv('stallo-products.csv', [
        ['SKU', 'Name', 'Brand', 'Category', 'Variation', 'Barcode', `Price (${currency})`, `Cost (${currency})`, 'Stock'],
        ...filtered.map((product) => [
          product.sku,
          product.name,
          product.brand ?? '',
          product.category ?? '',
          product.variation ?? '',
          product.barcode ?? '',
          product.base_price,
          product.cost_price,
          stockCount(product),
        ]),
      ], 'Export products');
    } catch (error) {
      Alert.alert('Could not export products', friendlyErrorMessage(error, 'The product catalog could not be shared.'));
    }
  };

  const resetForm = () => {
    setName('');
    setBrand('');
    setSku('');
    setSkuTouched(false);
    setBarcode('');
    setCategory('');
    setVariation('');
    setImageUrl('');
    setPrice('0');
    setCost('0');
    setReorderPoint('0');
    setInitialStock('0');
  };

  const chooseProductImage = async () => {
    if (!organizationId) {
      Alert.alert('Workspace unavailable', 'Choose a workspace before uploading a product image.');
      return;
    }
    setUploadingImage(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets[0]) return;

      const asset = result.assets[0];
      const response = await fetch(asset.uri);
      if (!response.ok) throw new Error('The selected image could not be read.');
      const imageData = await response.arrayBuffer();
      const suggestedExtension = asset.fileName?.split('.').pop()?.toLowerCase() || asset.mimeType?.split('/').pop()?.toLowerCase() || 'jpg';
      const extension = /^[a-z0-9]+$/.test(suggestedExtension) ? suggestedExtension : 'jpg';
      const path = `${organizationId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
      const contentType = asset.mimeType || 'image/jpeg';
      const { error } = await supabase.storage.from('product-images').upload(path, imageData, { contentType, upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from('product-images').getPublicUrl(path);
      setImageUrl(data.publicUrl);
    } catch (error) {
      console.error('Could not upload product image:', error);
      Alert.alert('Could not upload image', friendlyErrorMessage(error, 'We couldn’t upload that image. Check your connection and try again.'));
    } finally {
      setUploadingImage(false);
    }
  };

  const saveProduct = async () => {
    if (!organizationId) {
      Alert.alert('Workspace unavailable', 'Choose a workspace before adding products.');
      return;
    }
    if (editingProduct ? !canEdit : !canCreate) {
      Alert.alert('Permission required', `You don’t have permission to ${editingProduct ? 'edit' : 'create'} products.`);
      return;
    }
    if (!name.trim()) {
      Alert.alert('Product name required', 'Enter a name for this product.');
      return;
    }
    const values = {
      price: Number(price),
      cost: Number(cost),
      reorderPoint: Number(reorderPoint),
      initialStock: Number(initialStock),
    };
    if (Object.values(values).some((value) => !Number.isFinite(value) || value < 0)) {
      Alert.alert('Check product values', 'Prices, reorder point, and opening stock must be valid non-negative numbers.');
      return;
    }
    if (!Number.isInteger(values.reorderPoint) || !Number.isInteger(values.initialStock)) {
      Alert.alert('Whole quantities required', 'Reorder point and opening stock must be whole numbers.');
      return;
    }
    const normalizedImageUrl = imageUrl.trim();
    if (normalizedImageUrl && !/^https?:\/\//i.test(normalizedImageUrl)) {
      Alert.alert('Check image URL', 'Use a complete image address beginning with https:// or http://.');
      return;
    }

    const finalSku = sku.trim() || generateSku(name, businessName);
    const normalizedCategory = category.trim().replace(/\s+/g, ' ').toUpperCase() || null;
    const normalizedVariation = variation.trim().replace(/\s+/g, ' ') || null;
    const normalizedBrand = brand.trim().replace(/\s+/g, ' ') || null;
    const targetBranch = branchName === '__ALL__' ? 'Main' : branchName;
    const existingBranchInventory = editingProduct?.inventory?.find((item) => item.branch_name === targetBranch);
    const currentBranchStock = Number(existingBranchInventory?.current_stock || 0);

    setSaving(true);
    let createdProduct: Product | null = null;
    try {
      let duplicateQuery = supabase.from('products').select('id')
        .eq('organization_id', organizationId)
        .eq('sku', finalSku);
      if (editingProduct) duplicateQuery = duplicateQuery.neq('id', editingProduct.id);
      const { data: duplicate, error: duplicateError } = await duplicateQuery.maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) {
        Alert.alert('SKU already exists', 'Use a different SKU or regenerate the automatic SKU.');
        return;
      }

      if (editingProduct) {
        const { data: updated, error } = await supabase.from('products').update({
          name: normalizeName(name),
          sku: finalSku,
          brand: normalizedBrand,
          barcode: barcode.trim() || null,
          category: normalizedCategory,
          variation: normalizedVariation,
          image_url: normalizedImageUrl || null,
          base_price: values.price,
          cost_price: values.cost,
        }).eq('organization_id', organizationId).eq('id', editingProduct.id)
          .select('id,name,sku,barcode,brand,category,variation,image_url,base_price,cost_price')
          .single();
        if (error) throw error;

        const { error: inventoryError } = await supabase.from('inventory').upsert({
          product_id: editingProduct.id,
          branch_name: targetBranch,
          current_stock: currentBranchStock,
          reorder_point: values.reorderPoint,
          organization_id: organizationId,
        }, { onConflict: 'product_id,branch_name' });
        if (inventoryError) throw inventoryError;

        if (values.initialStock !== currentBranchStock) {
          const delta = values.initialStock - currentBranchStock;
          const { error: movementError } = await supabase.from('stock_movements').insert({
            product_id: editingProduct.id,
            type: 'ADJUSTMENT',
            quantity: delta,
            reason: 'Manual catalog edit',
            branch_name: targetBranch,
            unit_cost: values.cost,
            organization_id: organizationId,
          });
          if (movementError) throw movementError;
        }
        setAdding(false);
        setEditingProduct(null);
        resetForm();
        await load();
        return;
      }

      const { data: product, error } = await supabase.from('products').insert({
        organization_id: organizationId,
        name: normalizeName(name),
        sku: finalSku,
        brand: normalizedBrand,
        barcode: barcode.trim() || null,
        category: normalizedCategory,
        variation: normalizedVariation,
        image_url: normalizedImageUrl || null,
        base_price: values.price,
        cost_price: values.cost,
      }).select('id,name,sku,barcode,brand,category,variation,image_url,base_price,cost_price').single();
      if (error) throw error;
      if (!product) throw new Error('The product was not returned after creation.');
      createdProduct = product as Product;

      const { error: inventoryError } = await supabase.from('inventory').insert({
        product_id: product.id,
        branch_name: targetBranch,
        current_stock: 0,
        reorder_point: values.reorderPoint,
        organization_id: organizationId,
      });
      if (inventoryError) throw inventoryError;

      if (values.initialStock > 0) {
        const { error: movementError } = await supabase.from('stock_movements').insert({
          product_id: product.id,
          type: 'IN',
          quantity: values.initialStock,
          reason: 'Initial stock',
          branch_name: targetBranch,
          unit_cost: values.cost,
          organization_id: organizationId,
        });
        if (movementError) throw movementError;
      }

      setAdding(false);
      setEditingProduct(null);
      resetForm();
      await load();
    } catch (error) {
      console.error(createdProduct ? 'Product created, but its inventory setup failed:' : 'Could not create product:', error);
      if (createdProduct) {
        setAdding(false);
        resetForm();
        await load();
        Alert.alert('Product created, inventory incomplete', friendlyErrorMessage(error, 'The product was saved, but its branch stock setup failed. Review it in Inventory before retrying.'));
      } else {
        Alert.alert('Could not add product', friendlyErrorMessage(error, 'We couldn’t add this product. Please try again.'));
      }
    } finally {
      setSaving(false);
    }
  };

  const openAddProduct = () => {
    if (!canCreate) {
      Alert.alert('Permission required', 'You don’t have permission to create products.');
      return;
    }
    resetForm();
    setEditingProduct(null);
    setAdding(true);
  };

  const openEditProduct = (product: Product) => {
    if (!canEdit) return;
    const targetBranch = branchName === '__ALL__' ? 'Main' : branchName;
    setEditingProduct(product);
    setName(product.name);
    setBrand(product.brand ?? '');
    setSku(product.sku ?? '');
    setSkuTouched(true);
    setBarcode(product.barcode ?? '');
    setCategory(product.category ?? '');
    setVariation(product.variation ?? '');
    setImageUrl(product.image_url ?? '');
    setPrice(String(product.base_price ?? 0));
    setCost(String(product.cost_price ?? 0));
    setReorderPoint(String(product.inventory?.find((item) => item.branch_name === targetBranch)?.reorder_point ?? 0));
    setInitialStock(String(product.inventory?.find((item) => item.branch_name === targetBranch)?.current_stock ?? 0));
    setAdding(true);
  };

  const deleteProduct = (product: Product) => {
    if (!canDelete || !organizationId) return;
    Alert.alert('Delete product?', `${product.name} can only be deleted if it has no order or stock-movement history.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              const [{ data: orderItem, error: orderError }, { data: movement, error: movementError }] = await Promise.all([
                supabase.from('order_items').select('id').eq('organization_id', organizationId).eq('product_id', product.id).limit(1).maybeSingle(),
                supabase.from('stock_movements').select('id').eq('organization_id', organizationId).eq('product_id', product.id).limit(1).maybeSingle(),
              ]);
              if (orderError) throw orderError;
              if (movementError) throw movementError;
              if (orderItem || movement) {
                Alert.alert('Product history must be preserved', 'This product has sales or stock-movement history, so it cannot be deleted. Keep it in the catalog and edit its details instead.');
                return;
              }
              const { error: inventoryError } = await supabase.from('inventory').delete()
                .eq('organization_id', organizationId).eq('product_id', product.id);
              if (inventoryError) throw inventoryError;
              const { error } = await supabase.from('products').delete()
                .eq('organization_id', organizationId).eq('id', product.id);
              if (error) throw error;
              await load();
            } catch (error) {
              console.error('Could not delete product:', error);
              Alert.alert('Could not delete product', friendlyErrorMessage(error, 'The product could not be deleted.'));
            }
          })();
        },
      },
    ]);
  };

  const goBack = () => {
    router.replace(returnTo === 'home' ? '/(tabs)/index' : '/(tabs)/more');
  };

  const renderProduct = ({ item }: { item: Product }) => (
    <View style={styles.card}>
      {item.image_url ? <Image source={{ uri: item.image_url }} style={styles.productImage} /> : <View style={[styles.productImagePlaceholder, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="cube-outline" size={20} color={iconTileColors.foreground(colors.primaryForeground)} /></View>}
      <View style={styles.productInfo}>
        <Text style={styles.name} numberOfLines={2}>{item.name}</Text>
        <Text style={styles.meta} numberOfLines={1}>{item.sku || item.barcode || 'No SKU'} · {stockCount(item)} in stock</Text>
        {(item.brand || item.category || item.variation) ? (
          <Text style={styles.meta} numberOfLines={1}>{[item.brand, item.category, item.variation].filter(Boolean).join(' · ')}</Text>
        ) : null}
        <Text style={styles.price}>{formatAmount(Number(item.base_price || 0))}</Text>
      </View>
      {(canEdit || canDelete) && <View style={styles.productActions}>
        {canEdit && <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} onPress={() => openEditProduct(item)} style={[styles.productAction, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="create-outline" size={18} color={iconTileColors.foreground(colors.primaryForeground)} /></Pressable>}
        {canDelete && <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${item.name}`} onPress={() => deleteProduct(item)} style={[styles.productAction, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="trash-outline" size={18} color={iconTileColors.foreground(colors.danger)} /></Pressable>}
      </View>}
    </View>
  );
  const renderCatalogEntry = ({ item }: { item: CatalogEntry }) => item.kind === 'product'
    ? renderProduct({ item: item.item })
    : (
      <View style={styles.card}>
        <View style={[styles.productImagePlaceholder, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="construct" size={20} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
        <View style={styles.productInfo}>
          <Text style={styles.name} numberOfLines={2}>{item.item.name}</Text>
          <Text style={styles.meta} numberOfLines={1}>{item.item.duration_minutes} min · {item.item.active ? 'Active' : 'Inactive'}</Text>
          {!!item.item.description && <Text style={styles.meta} numberOfLines={1}>{item.item.description}</Text>}
          <Text style={styles.price}>{formatAmount(Number(item.item.price || 0))}</Text>
        </View>
      </View>
    );

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <AppBackButton accessibilityLabel="Go back from catalog" hitSlop={8} onPress={goBack} style={styles.back} />
          <View><Text style={styles.title}>Catalog</Text><Text style={styles.subtitle}>{branchName === '__ALL__' ? 'All branches' : branchName}</Text></View>
        </View>
        {canViewProducts && catalogView !== 'services' && <View style={styles.headerActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Export products" onPress={() => void exportProducts()} style={[styles.importButton, { backgroundColor: iconTileColors.background(colors.card) }]}>
            <Ionicons name="download-outline" size={16} color={iconTileColors.foreground(colors.primaryForeground)} />
          </Pressable>
          {canCreate && <Pressable accessibilityRole="button" onPress={() => router.push('/import-products')} style={styles.importButton}>
            <Ionicons name="document-text" size={16} color={colors.primaryForeground} />
            <Text style={styles.importText}>Import</Text>
          </Pressable>}
          {canCreate && <Pressable accessibilityRole="button" accessibilityLabel="Add product" disabled={saving} onPress={openAddProduct} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}>
            <Ionicons name="add" size={24} color={iconTileColors.foreground(colors.onPrimary)} />
          </Pressable>}
        </View>}
        {canCreate && !canViewProducts && catalogView !== 'services' && <Pressable accessibilityRole="button" accessibilityLabel="Add product" disabled={saving} onPress={openAddProduct} style={[styles.add, { backgroundColor: iconTileColors.background(colors.primary) }]}>
          <Ionicons name="add" size={24} color={iconTileColors.foreground(colors.onPrimary)} />
        </Pressable>}
      </View>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} placeholder={`Search ${catalogView === 'products' ? 'products' : catalogView === 'services' ? 'services' : 'products and services'}`} style={styles.search} returnKeyType="search" />
      </View>
      <View style={styles.catalogTabs}>
        {catalogTabs.map((tab) => (
          <Pressable key={tab.key} accessibilityRole="button" accessibilityState={{ selected: catalogView === tab.key }} onPress={() => setCatalogView(tab.key)} style={[styles.catalogTab, catalogView === tab.key && styles.catalogTabSelected]}>
            <Text numberOfLines={1} style={[styles.catalogTabText, catalogView === tab.key && styles.catalogTabTextSelected]}>{tab.label}</Text>
          </Pressable>
        ))}
      </View>
      {catalogView !== 'services' && canViewProducts && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll} contentContainerStyle={styles.filters}>
          {['all', ...categories, ...(rows.some((row) => !row.category?.trim()) ? ['Uncategorized'] : [])].map((value) => (
            <Pressable key={value} onPress={() => setSelectedCategory(value)} style={[styles.filterChip, selectedCategory === value && styles.filterChipActive]}>
              <Text style={[styles.filterText, selectedCategory === value && styles.filterTextActive]}>{value === 'all' ? 'All categories' : value}</Text>
            </Pressable>
          ))}
          {([
            ['all', 'Any stock'],
            ['low', 'Low stock'],
            ['out', 'Out of stock'],
          ] as const).map(([value, label]) => (
            <Pressable key={value} onPress={() => setStockFilter(value)} style={[styles.filterChip, stockFilter === value && styles.filterChipActive]}>
              <Text style={[styles.filterText, stockFilter === value && styles.filterTextActive]}>{label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {catalogView !== 'products' && canViewServices && <Pressable accessibilityRole="button" onPress={() => router.push('/workspace/services')} style={styles.serviceCatalogButton}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="construct" size={17} color={colors.primaryForeground} />
          <Text style={styles.serviceCatalogButtonText}>Manage service catalog</Text>
        </View>
        <Ionicons name="chevron-forward" size={17} color={colors.primaryForeground} />
      </Pressable>}
      {loading ? <LoadingState label="Loading product catalogue" variant="list" itemType="product" count={5} /> : (
        <FlatList
          data={catalogEntries}
          keyExtractor={(entry) => `${entry.kind}:${entry.item.id}`}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} tintColor={colors.primaryForeground} />}
          contentContainerStyle={styles.list}
          renderItem={renderCatalogEntry}
          ListEmptyComponent={<Text style={styles.empty}>{!canViewProducts && !canViewServices ? 'You need product or service view permission to see this catalog.' : catalogView === 'products' ? 'No products match these filters. Add a product or adjust your search.' : catalogView === 'services' ? 'No services found. Add service offerings in the service catalog.' : 'No products or services found in this catalog.'}</Text>}
        />
      )}
      <Modal visible={adding} transparent animationType="slide" onRequestClose={() => { if (!saving && !uploadingImage) setAdding(false); }}>
        <View style={styles.overlay}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss product form" disabled={saving || uploadingImage} onPress={() => { setAdding(false); setEditingProduct(null); }} style={StyleSheet.absoluteFill} />
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetWrap}>
            <View style={styles.modal}>
              <View style={styles.modalHeader}>
                <View><Text style={styles.modalTitle}>{editingProduct ? 'Edit product' : 'Add product'}</Text><Text style={styles.modalSubtitle}>{editingProduct ? 'Product details and stock adjustment' : 'Product details and opening stock'}</Text></View>
                <Pressable accessibilityRole="button" accessibilityLabel="Close product form" disabled={saving || uploadingImage} onPress={() => { setAdding(false); setEditingProduct(null); }} style={[styles.close, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="close" size={20} color={iconTileColors.foreground(colors.muted)} /></Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <Field label="Product name *">
                  <TextInput value={name} onChangeText={setName} placeholder="e.g. Classic T-shirt" autoCapitalize="words" style={styles.input} />
                </Field>
                <View style={styles.twoColumns}>
                  <Field label="Brand">
                    <TextInput value={brand} onChangeText={setBrand} placeholder="Optional" autoCapitalize="words" style={styles.input} />
                  </Field>
                  <Field label="Category">
                    <TextInput value={category} onChangeText={setCategory} placeholder="Choose or enter a category" autoCapitalize="words" style={styles.input} />
                  </Field>
                </View>
                {categories.length > 0 ? (
                  <ScrollView horizontal style={{ width: '100%' }} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow}>
                    {categories.slice(0, 12).map((value) => (
                      <Pressable key={value} onPress={() => setCategory(value)} style={[styles.categoryChip, category.toLowerCase() === value.toLowerCase() && styles.categoryChipActive]}>
                        <Text style={[styles.categoryText, category.toLowerCase() === value.toLowerCase() && styles.categoryTextActive]}>{value}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                ) : null}
                <Field label="SKU *">
                  <View style={styles.skuRow}>
                    <TextInput value={sku} onChangeText={(value) => { setSku(value); setSkuTouched(true); }} placeholder="Generated from product name" autoCapitalize="characters" style={[styles.input, styles.skuInput]} />
                    <Pressable accessibilityRole="button" onPress={() => { setSkuTouched(false); setSku(generateSku(name, businessName)); }} style={styles.autoSku}><Text style={styles.autoSkuText}>Auto</Text></Pressable>
                  </View>
                </Field>
                <View style={styles.twoColumns}>
                  <Field label="Product image">
                    <View style={styles.imageRow}>
                      {imageUrl ? <Image source={{ uri: imageUrl }} style={styles.imagePreview} /> : <View style={styles.imagePreviewPlaceholder}><Ionicons name="image-outline" size={20} color={colors.primaryForeground} /></View>}
                      <Pressable accessibilityRole="button" accessibilityLabel={uploadingImage ? 'Uploading product image' : 'Choose product photo'} disabled={uploadingImage} onPress={() => void chooseProductImage()} style={[styles.imageAction, styles.imageActionCompact]}>
                        <Text style={styles.imageActionText}>{uploadingImage ? 'Uploading…' : 'Choose photo'}</Text>
                      </Pressable>
                      {imageUrl ? <Pressable accessibilityRole="button" accessibilityLabel="Remove product image" onPress={() => setImageUrl('')} style={[styles.removeImage, { backgroundColor: iconTileColors.background(colors.dangerSoft) }]}><Ionicons name="close" size={16} color={iconTileColors.foreground(colors.danger)} /></Pressable> : null}
                    </View>
                  </Field>
                  <Field label="Barcode">
                    <TextInput value={barcode} onChangeText={setBarcode} placeholder="Scan or type barcode" style={styles.input} />
                  </Field>
                </View>
                <View style={styles.twoColumns}>
                  <Field label={`Selling price (${currency})`}>
                    <TextInput value={price} onChangeText={setPrice} keyboardType="decimal-pad" style={styles.input} />
                  </Field>
                  <Field label={`Cost price (${currency})`}>
                    <TextInput value={cost} onChangeText={setCost} keyboardType="decimal-pad" style={styles.input} />
                  </Field>
                </View>
                <View style={styles.threeColumns}>
                  <Field label="Variation" wide reserveHintSpace>
                    <TextInput value={variation} onChangeText={setVariation} placeholder="e.g. Red / XL" autoCapitalize="words" style={styles.input} />
                  </Field>
                  <Field label="Reorder point" reserveHintSpace>
                    <TextInput value={reorderPoint} onChangeText={setReorderPoint} keyboardType="number-pad" style={styles.input} />
                  </Field>
                  <Field label={editingProduct ? 'Current stock' : 'Initial stock'} hint={branchName === '__ALL__' ? 'Main' : branchName}>
                    <TextInput value={initialStock} onChangeText={setInitialStock} keyboardType="number-pad" style={styles.input} />
                  </Field>
                </View>
                <Text style={styles.stockHint}>Opening stock is recorded as an auditable stock movement.</Text>
              </ScrollView>
              <View style={styles.modalActions}>
                <Pressable accessibilityRole="button" disabled={saving || uploadingImage} onPress={() => { setAdding(false); setEditingProduct(null); }} style={styles.cancel}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={saving || uploadingImage} onPress={() => void saveProduct()} style={[styles.save, (saving || uploadingImage) && styles.disabled]}>
                  <Text style={styles.saveText}>{saving ? 'Saving…' : uploadingImage ? 'Uploading image…' : editingProduct ? 'Save product' : 'Create product'}</Text>
                </Pressable>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Field({ label, children, hint, wide = false, reserveHintSpace = false }: { label: string; children: React.ReactNode; hint?: string; wide?: boolean; reserveHintSpace?: boolean }) {
  return <View style={[styles.field, wide && styles.wideField]}><Text style={styles.fieldLabel}>{label}</Text>{hint ? <Text style={styles.fieldHint}>{hint}</Text> : reserveHintSpace ? <View style={styles.fieldHintSpacer} /> : null}{children}</View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { height: 65, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 22, fontWeight: '600', color: colors.text },
  subtitle: { fontSize: 11, color: colors.muted, marginTop: 2 },
  headerCopy: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  importButton: { height: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.primarySoft },
  importText: { color: colors.primaryForeground, fontSize: 11, fontWeight: '700' },
  back: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
  add: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  searchWrap: { height: 48, margin: 12, marginBottom: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', gap: 8 },
  search: { flex: 1, fontSize: 15, color: colors.text },
  catalogTabs: { flexDirection: 'row', marginHorizontal: 12, marginBottom: 8, padding: 4, borderRadius: 13, backgroundColor: colors.backgroundSecondary },
  catalogTab: { flex: 1, height: 38, minWidth: 0, paddingHorizontal: 3, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  catalogTabSelected: { backgroundColor: colors.card },
  catalogTabText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  catalogTabTextSelected: { color: colors.primaryForeground },
  filterScroll: { height: 42, flexGrow: 0, flexShrink: 0 },
  filters: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  filterChip: { height: 32, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  filterChipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  filterText: { color: colors.secondaryText, fontSize: 10, fontWeight: '600' },
  filterTextActive: { color: colors.primaryForeground },
  serviceCatalogButton: { minHeight: 42, marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.primarySoft, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  serviceCatalogButtonText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '600' },
  list: { padding: 12, gap: 8, paddingBottom: 30, flexGrow: 1 },
  card: { minHeight: 76, backgroundColor: colors.card, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
  productImage: { width: 46, height: 46, borderRadius: 13, backgroundColor: colors.backgroundSecondary },
  productImagePlaceholder: { width: 46, height: 46, borderRadius: 13, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  productInfo: { flex: 1 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text },
  meta: { fontSize: 10, color: colors.secondaryText, marginTop: 4 },
  price: { fontSize: 13, fontWeight: '600', color: colors.primaryForeground, marginTop: 5 },
  productActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  productAction: { width: 42, height: 42, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  empty: { textAlign: 'center', padding: 32, color: colors.muted, fontSize: 13 },
  overlay: { flex: 1, backgroundColor: colors.veil, justifyContent: 'flex-end' },
  sheetWrap: { maxHeight: '94%', justifyContent: 'flex-end' },
  modal: { maxHeight: '100%', backgroundColor: colors.surfaceElevated, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 24 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  modalTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  modalSubtitle: { fontSize: 11, color: colors.secondaryText, marginTop: 3 },
  close: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  form: { gap: 12, paddingBottom: 12 },
  field: { flex: 1, gap: 6 },
  wideField: { flex: 1.4 },
  fieldLabel: { color: colors.text, fontSize: 12, fontWeight: '600' },
  fieldHint: { color: colors.secondaryText, fontSize: 10, lineHeight: 12 },
  fieldHintSpacer: { height: 12 },
  input: { height: 44, borderRadius: 12, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, fontSize: 14, color: colors.text, backgroundColor: colors.card },
  skuRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  skuInput: { flex: 1 },
  autoSku: { height: 42, paddingHorizontal: 13, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  imageRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  imagePreview: { width: 40, height: 40, borderRadius: 11, backgroundColor: colors.backgroundSecondary },
  imagePreviewPlaceholder: { width: 40, height: 40, borderRadius: 11, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  imageAction: { height: 38, paddingHorizontal: 12, borderRadius: 11, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  imageActionCompact: { flex: 1, minWidth: 0, paddingHorizontal: 4 },
  imageActionText: { color: colors.primaryForeground, fontSize: 10, fontWeight: '700' },
  removeImage: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.dangerSoft, alignItems: 'center', justifyContent: 'center' },
  autoSkuText: { color: colors.primaryForeground, fontSize: 12, fontWeight: '700' },
  categoryRow: { gap: 6, paddingTop: 7 },
  categoryChip: { paddingHorizontal: 10, height: 30, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  categoryChipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder },
  categoryText: { color: colors.secondaryText, fontSize: 10, fontWeight: '600' },
  categoryTextActive: { color: colors.primaryForeground },
  twoColumns: { flexDirection: 'row', gap: 10 },
  threeColumns: { flexDirection: 'row', gap: 8 },
  stockHint: { color: colors.muted, fontSize: 10, lineHeight: 15 },
  modalActions: { flexDirection: 'row', gap: 10, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancel: { flex: 1, height: 46, borderRadius: 13, backgroundColor: colors.backgroundSecondary, alignItems: 'center', justifyContent: 'center' },
  cancelText: { fontSize: 13, fontWeight: '600', color: colors.text },
  save: { flex: 1.4, height: 46, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontSize: 13, fontWeight: '700', color: colors.onPrimary },
  disabled: { opacity: 0.5 },
});
