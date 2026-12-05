import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Image, Pressable, RefreshControl, ScrollView, StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { AppIcon as Ionicons, type AppIconName } from '../../src/AppIcon';
import { supabase } from '../../src/supabase';
import { colors, useIconTileColors } from '../../src/theme';
import { useAuth } from '../../src/auth';
import { getNativeWorkspace } from '../../src/workspace';
import { LoadingOverlay } from '../../src/LoadingState';
import { AppText as Text } from '../../src/Typography';
import { friendlyErrorMessage } from '../../src/errorHandling';

type Summary = { day: string; total_sales: number; gross_profit: number; order_count: number; branch_name: string | null };
type LowStock = { inventory_id: string; name: string; sku: string | null; branch_name: string; current_stock: number; reorder_point: number };
type Customer = { id: string; name: string; total_spent: number; balance: number };
type Product = { product_id: string; name: string; sku: string | null; revenue: number; units: number };
type ProductSaleRow = { product_id: string | null; product_name: string | null; product_sku: string | null; subtotal: number; quantity: number };
type RecentOrder = {
  id: string;
  reference_id: string | null;
  status: string;
  total_amount: number;
  created_at: string;
  customer: { name: string | null } | { name: string | null }[] | null;
};
type PaidOrderTime = { created_at: string; paid_at: string | null; total_amount: number | string };
type Period = '1d' | '7d' | '30d' | '90d' | '1y';

const periods: { key: Period; label: string; days: number }[] = [
  { key: '1d', label: 'Today', days: 1 },
  { key: '7d', label: '7 days', days: 7 },
  { key: '30d', label: '30 days', days: 30 },
  { key: '90d', label: '90 days', days: 90 },
  { key: '1y', label: 'Year', days: 365 },
];

const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const offsetDate = (key: string, days: number) => {
  const date = new Date(`${key}T00:00:00`);
  date.setDate(date.getDate() + days);
  return dateKey(date);
};
const amount = (value: number, currency = '₦') => `${currency}${Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const orderCustomer = (customer: RecentOrder['customer']) => Array.isArray(customer) ? customer[0]?.name : customer?.name;

function buildChartData(period: Period, sales: Summary[], todayOrders: PaidOrderTime[], today: string) {
  if (period === '1d') {
    const hourlySales = Array.from({ length: 24 }, () => 0);
    for (const order of todayOrders) {
      const paidAt = new Date(order.paid_at ?? order.created_at);
      if (Number.isNaN(paidAt.getTime()) || dateKey(paidAt) !== today) continue;
      const hour = paidAt.getHours();
      hourlySales[hour] += Number(order.total_amount || 0);
    }
    return hourlySales.map((value, hour) => ({
      label: hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`,
      value,
    }));
  }

  const days = periods.find((item) => item.key === period)?.days ?? 7;
  const startDate = offsetDate(today, -(days - 1));
  const indexed = new Map<string, number>();
  for (const row of sales) indexed.set(row.day, (indexed.get(row.day) ?? 0) + Number(row.total_sales || 0));
  const dailyPoints = Array.from({ length: days }, (_, index) => {
    const day = offsetDate(today, index - days + 1);
    return { day, value: indexed.get(day) ?? 0 };
  });

  if (period === '90d') {
    return Array.from({ length: Math.ceil(dailyPoints.length / 7) }, (_, index) => {
      const subset = dailyPoints.slice(index * 7, (index + 1) * 7);
      const date = new Date(`${subset[0].day}T00:00:00`);
      return {
        label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        value: subset.reduce((sum, point) => sum + point.value, 0),
      };
    });
  }

  if (period === '1y') {
    const monthlySales = new Map<string, number>();
    for (const point of dailyPoints) {
      const month = point.day.slice(0, 7);
      monthlySales.set(month, (monthlySales.get(month) ?? 0) + point.value);
    }
    const months: string[] = [];
    const monthCursor = new Date(`${startDate}T00:00:00`);
    monthCursor.setDate(1);
    const lastDate = new Date(`${today}T00:00:00`);
    while (monthCursor <= lastDate) {
      months.push(`${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, '0')}`);
      monthCursor.setMonth(monthCursor.getMonth() + 1);
    }
    return months.map((month) => ({
      label: new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
      value: monthlySales.get(month) ?? 0,
    }));
  }

  return dailyPoints.map(({ day, value }) => ({
    label: new Date(`${day}T00:00:00`).toLocaleDateString(
      undefined,
      period === '7d' ? { weekday: 'short' } : { month: 'short', day: 'numeric' },
    ),
    value,
  }));
}

function AnimatedBarChart({ data }: { data: { label: string; value: number }[] }) {
  const barHeights = useRef<Animated.Value[]>([]).current;
  while (barHeights.length < data.length) barHeights.push(new Animated.Value(0));
  const maximum = Math.max(1, ...data.map((point) => point.value));

  useEffect(() => {
    const animation = Animated.stagger(28, data.map((point, index) => {
      barHeights[index].setValue(0);
      return Animated.timing(barHeights[index], {
        toValue: point.value === 0 ? 0 : Math.max(3, (point.value / maximum) * 92),
        duration: 520,
        useNativeDriver: false,
      });
    }));
    animation.start();
    return () => animation.stop();
  }, [barHeights, data, maximum]);

  return (
    <View>
      <View style={styles.barPlot}>
        {[12, 59, 106].map((top) => <View key={top} style={[styles.barGridLine, { top }]} />)}
        <View style={[styles.barRow, { gap: data.length > 14 ? 1 : 4 }]}>
          {data.map((point, index) => (
            <View key={`${point.label}-${index}`} style={styles.barTrack}>
              <Animated.View style={[styles.bar, { height: barHeights[index] }]} />
            </View>
          ))}
        </View>
      </View>
      <View style={styles.chartAxis}>
        <Text style={styles.chartAxisLabel}>{data[0]?.label}</Text>
        <Text style={styles.chartAxisLabel}>{data[data.length - 1]?.label}</Text>
      </View>
    </View>
  );
}

export default function DashboardScreen() {
  const iconTileColors = useIconTileColors();
  const isDark = useColorScheme() === 'dark';
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [period, setPeriod] = useState<Period>('7d');
  const [refreshKey, setRefreshKey] = useState(0);
  const [sales, setSales] = useState<Summary[]>([]);
  const [todaySales, setTodaySales] = useState<Summary[]>([]);
  const [todayOrderSales, setTodayOrderSales] = useState<PaidOrderTime[]>([]);
  const [lowStock, setLowStock] = useState<LowStock[]>([]);
  const [lowStockCount, setLowStockCount] = useState(0);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [recentOrders, setRecentOrders] = useState<RecentOrder[]>([]);
  const [receivables, setReceivables] = useState(0);
  const [organizationName, setOrganizationName] = useState('USER');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [currency, setCurrency] = useState('₦');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [amountVisible, setAmountVisible] = useState(true);
  const [unreadNotifications, setUnreadNotifications] = useState(0);

  useFocusEffect(React.useCallback(() => {
    if (!user) {
      setUnreadNotifications(0);
      return;
    }
    let active = true;
    const loadUnreadCount = async () => {
      try {
        const workspace = await getNativeWorkspace(user.id);
        const accountQuery = supabase.from('notifications')
          .select('id', { count: 'exact', head: true })
          .is('organization_id', null)
          .eq('user_id', user.id)
          .eq('read', false);
        const organizationQuery = workspace.organizationId
          ? supabase.from('notifications')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', workspace.organizationId)
            .eq('read', false)
          : null;
        const [accountResult, organizationResult] = await Promise.all([
          accountQuery,
          organizationQuery,
        ]);
        if (accountResult.error) throw accountResult.error;
        if (organizationResult?.error) throw organizationResult.error;
        if (active) {
          setUnreadNotifications((accountResult.count ?? 0) + (organizationResult?.count ?? 0));
        }
      } catch (error) {
        console.error('Could not load unread notification count:', error);
        if (active) {
          Alert.alert('Notifications unavailable', friendlyErrorMessage(error, 'We couldn’t check your notifications.'));
        }
      }
    };
    void loadUnreadCount();
    const refreshTimer = setInterval(() => { void loadUnreadCount(); }, 60000);
    return () => {
      active = false;
      clearInterval(refreshTimer);
    };
  }, [user?.id]));

  useFocusEffect(React.useCallback(() => {
    let active = true;
    const load = async () => {
      if (!user) return;
      setLoading(true);
      setErrorMessage(null);
      try {
        const workspace = await getNativeWorkspace(user.id);
        if (!active) return;
        setOrganizationName(workspace.organizationName);
        setLogoUrl(workspace.logoUrl);
        setCurrency(workspace.currency || '₦');
        if (!workspace.organizationId) {
          setSales([]);
          setTodaySales([]);
          setTodayOrderSales([]);
          setLowStock([]);
          setLowStockCount(0);
          setCustomers([]);
          setProducts([]);
          setRecentOrders([]);
          setReceivables(0);
          return;
        }

        const organizationId = workspace.organizationId;
        const today = dateKey(new Date());
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const now = new Date();
        const days = periods.find((item) => item.key === period)?.days ?? 7;
        const startDate = offsetDate(today, -(days - 1));
        const startPrevious = offsetDate(startDate, -days);
        const endPrevious = offsetDate(startDate, -1);
        const [summaryResult, todayResult, lowResult, debtResult, customerResult, productSalesResult, ordersResult, hourlySalesResult] = await Promise.all([
          supabase.from('daily_summary').select('day,total_sales,gross_profit,order_count,branch_name').eq('organization_id', organizationId).gte('day', startDate).lte('day', today),
          supabase.from('daily_summary').select('day,total_sales,gross_profit,order_count,branch_name').eq('organization_id', organizationId).gte('day', today).lte('day', today),
          supabase.from('low_stock_alerts').select('inventory_id,name,sku,branch_name,current_stock,reorder_point', { count: 'exact' }).eq('organization_id', organizationId).order('deficit', { ascending: false }).limit(5),
          supabase.from('customer_debts').select('remaining_balance').eq('organization_id', organizationId).in('status', ['OPEN', 'PARTIAL']),
          supabase.from('customers').select('id,name,total_spent,balance').eq('organization_id', organizationId).order('total_spent', { ascending: false }).limit(3),
          supabase.from('order_items').select('product_id,product_name,product_sku,subtotal,quantity,orders!order_items_order_id_fkey!inner(status)').eq('organization_id', organizationId).eq('orders.status', 'PAID').gte('created_at', offsetDate(today, -29)).order('created_at', { ascending: false }).limit(5000),
          supabase.from('orders').select('id,reference_id,status,total_amount,created_at,customer:customers(name)').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(4),
          supabase.from('orders').select('created_at,paid_at,total_amount').eq('organization_id', organizationId).eq('status', 'PAID')
            .or(`and(paid_at.gte.${dayStart.toISOString()},paid_at.lte.${now.toISOString()}),and(paid_at.is.null,created_at.gte.${dayStart.toISOString()},created_at.lte.${now.toISOString()})`),
        ]);
        const firstError = summaryResult.error ?? todayResult.error ?? lowResult.error ?? debtResult.error ?? customerResult.error ?? productSalesResult.error ?? ordersResult.error ?? hourlySalesResult.error;
        if (firstError) throw firstError;

        const productTotals = new Map<string, Product>();
        for (const row of (productSalesResult.data ?? []) as ProductSaleRow[]) {
          const key = row.product_id ?? row.product_name ?? 'product';
          const current = productTotals.get(key) ?? { product_id: key, name: row.product_name || 'Product', sku: row.product_sku, revenue: 0, units: 0 };
          current.revenue += Number(row.subtotal || 0);
          current.units += Number(row.quantity || 0);
          productTotals.set(key, current);
        }
        const topProducts = [...productTotals.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 3);
        if (!active) return;
        setSales((summaryResult.data ?? []) as Summary[]);
        setTodaySales((todayResult.data ?? []) as Summary[]);
        setTodayOrderSales((hourlySalesResult.data ?? []) as PaidOrderTime[]);
        setLowStock((lowResult.data ?? []) as LowStock[]);
        setLowStockCount(lowResult.count ?? 0);
        setReceivables((debtResult.data ?? []).reduce((total, debt) => total + Number(debt.remaining_balance || 0), 0));
        setCustomers((customerResult.data ?? []) as Customer[]);
        setProducts(topProducts);
        setRecentOrders((ordersResult.data ?? []) as RecentOrder[]);
      } catch (error) {
        if (!active) return;
        console.error('Could not load business overview:', error);
        setErrorMessage(friendlyErrorMessage(error, 'We couldn’t load your business overview. Pull down to try again.'));
      } finally {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void load();
    return () => { active = false; };
  }, [user?.id, period, refreshKey]));

  useFocusEffect(React.useCallback(() => {
    if (!user?.id) return;
    let active = true;
    void getNativeWorkspace(user.id)
      .then((workspace) => {
        if (active) setLogoUrl(workspace.logoUrl);
      })
      .catch((error) => console.warn('Unable to refresh business photo on Home screen.', error));
    return () => { active = false; };
  }, [user?.id]));

  const currentTotals = useMemo(() => sales.reduce((total, row) => ({
    sales: total.sales + Number(row.total_sales || 0),
    profit: total.profit + Number(row.gross_profit || 0),
    orders: total.orders + Number(row.order_count || 0),
  }), { sales: 0, profit: 0, orders: 0 }), [sales]);
  const todayTotals = useMemo(() => todaySales.reduce((total, row) => ({
    sales: total.sales + Number(row.total_sales || 0),
    profit: total.profit + Number(row.gross_profit || 0),
    orders: total.orders + Number(row.order_count || 0),
  }), { sales: 0, profit: 0, orders: 0 }), [todaySales]);
  const chartData = useMemo(() => {
    return buildChartData(period, sales, todayOrderSales, dateKey(new Date()));
  }, [period, sales, todayOrderSales]);
  const activePeriod = periods.find((item) => item.key === period)?.label ?? '7 days';
  const chartInterval = period === '1d' ? 'hourly sales' : period === '90d' ? 'weekly sales' : period === '1y' ? 'monthly sales' : 'daily sales';

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <View style={[styles.avatar, logoUrl && styles.logoAvatar]}>
          {logoUrl
            ? <Image source={{ uri: logoUrl }} style={styles.avatarImage} resizeMode="cover" onError={() => setLogoUrl(null)} />
            : <Text style={styles.avatarText}>{(user?.email?.[0] ?? 'U').toUpperCase()}</Text>}
        </View>
        <View style={styles.headingGroup}>
          <Text style={styles.eyebrow}>{organizationName.toUpperCase()}</Text>
          <Text style={styles.heading}>Business overview</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={unreadNotifications ? `Notifications, ${unreadNotifications} unread` : 'Notifications'}
          onPress={() => router.push('/notifications')}
          style={({ pressed }) => [styles.notificationButton, pressed && styles.rowPressed]}
        >
          <Ionicons name="notifications" size={21} color={colors.text} />
          {unreadNotifications > 0 && (
            <View style={styles.notificationBadge}>
              <Text style={styles.notificationBadgeText}>
                {unreadNotifications > 99 ? '99+' : unreadNotifications}
              </Text>
            </View>
          )}
        </Pressable>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setLoading(true); setRefreshing(true); setRefreshKey((value) => value + 1); }} tintColor={colors.primaryForeground} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.periods}>
          {periods.map((option) => (
            <Pressable key={option.key} accessibilityRole="button" accessibilityState={{ selected: period === option.key }} onPress={() => {
              if (period === option.key) return;
              setLoading(true);
              setPeriod(option.key);
            }} style={[styles.period, period === option.key && (isDark ? styles.periodActive : styles.periodActiveLight)]}>
              <Text style={[styles.periodText, period === option.key && (isDark ? styles.periodTextActive : styles.periodTextActiveLight)]}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
        {errorMessage ? (
          <View style={styles.errorCard}>
            <Ionicons name="cloud-offline-outline" size={24} color={colors.danger} />
            <Text style={styles.errorTitle}>Overview could not be loaded</Text>
            <Text style={styles.errorText}>{errorMessage}</Text>
            <Pressable style={styles.retry} onPress={() => setRefreshKey((value) => value + 1)}><Text style={styles.retryText}>Try again</Text></Pressable>
          </View>
        ) : (
          <>
            <View style={styles.hero}>
              <View style={styles.heroTop}>
                <View style={styles.heroDetails}>
                  <View style={styles.heroLabelRow}>
                    <Text style={[styles.heroLabel, isDark && styles.darkHeroText]}>Sales · {activePeriod}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={amountVisible ? 'Hide sales amount' : 'Show sales amount'}
                      onPress={() => setAmountVisible((visible) => !visible)}
                      hitSlop={8}
                      style={styles.amountToggle}
                    >
                      <Ionicons name={amountVisible ? 'eye-outline' : 'eye-off-outline'} size={18} color={isDark ? '#000000' : colors.brandCardText} />
                    </Pressable>
                  </View>
                  <View style={styles.heroAmountRow}>
                    <Text style={[styles.heroValue, isDark && styles.darkHeroText]} numberOfLines={1} adjustsFontSizeToFit>
                      <Text style={styles.heroCurrency}>{currency}</Text>
                      {amountVisible ? amount(currentTotals.sales, currency).slice(currency.length) : '••••••'}
                    </Text>
                  </View>
                </View>
                <View style={[styles.heroIcon, { backgroundColor: iconTileColors.background(colors.brandCardIconSurface) }]}><Ionicons name="trending-up" size={22} color={iconTileColors.foreground(isDark ? colors.primary : colors.brandCardIconForeground)} /></View>
              </View>
              <View style={styles.heroFooter}>
                <Text style={[styles.heroFootnote, isDark && styles.darkHeroText]}>{period === '1d' ? 'Business performance today' : `Across the last ${period === '1y' ? '365 days' : activePeriod.toLowerCase()}`}</Text>
                <Text style={[styles.heroFootnote, isDark && styles.darkHeroText]}>{currentTotals.orders.toLocaleString()} orders</Text>
              </View>
            </View>
            <View style={styles.metricRow}>
              <Metric label="Orders today" value={todayTotals.orders.toLocaleString()} icon="receipt-outline" isDark={isDark} />
              <Metric label="Gross profit" value={amount(todayTotals.profit, currency)} icon="wallet-outline" emphasized isDark={isDark} />
              <Metric label="Low stock" value={lowStockCount > 99 ? '99+' : String(lowStockCount)} icon="cube-outline" isDark={isDark} />
            </View>
            <View style={styles.sectionHeader}>
              <View><Text style={styles.sectionTitle}>Performance trend</Text><Text style={styles.sectionCaption}>{activePeriod} · {chartInterval}</Text></View>
            </View>
            <View style={styles.chartCard}>
              {chartData.every((point) => point.value === 0) ? (
                <View style={styles.chartEmpty}><Ionicons name="analytics-outline" size={26} color={colors.primaryForeground} /><Text style={styles.chartEmptyTitle}>Your sales activity will appear here</Text><Text style={styles.chartEmptyCaption}>Complete a sale to start tracking performance.</Text></View>
              ) : (
                <AnimatedBarChart data={chartData} />
              )}
            </View>
            <View style={styles.sectionHeader}>
              <View><Text style={styles.sectionTitle}>Business signals</Text><Text style={styles.sectionCaption}>What may need your attention</Text></View>
            </View>
            <View style={[styles.signalCard, !isDark && styles.lightCardBorder]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View outstanding receivables"
                onPress={() => router.push('/workspace/debtors')}
                style={({ pressed }) => [styles.signalTop, pressed && styles.rowPressed]}
              >
                <View style={styles.signalIcon}><Ionicons name="wallet-outline" size={18} color={colors.warning} /></View>
                <View style={{ flex: 1 }}><Text style={styles.signalTitle}>Outstanding receivables</Text><Text style={styles.signalCaption}>Open customer balances</Text></View>
                <Text style={styles.signalAmount}>{amount(receivables, currency)}</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.muted} />
              </Pressable>
              {lowStock.length > 0 && <View style={styles.divider} />}
              {lowStock.map((item, index) => (
                <View key={item.inventory_id}>
                  {index > 0 && <View style={styles.divider} />}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`View ${item.name} in inventory`}
                    onPress={() => router.push('/workspace/inventory')}
                    style={({ pressed }) => [styles.signalRow, pressed && styles.rowPressed]}
                  >
                    <View style={styles.stockDot} />
                    <View style={{ flex: 1 }}><Text style={styles.signalTitle}>{item.name}</Text><Text style={styles.signalCaption}>{item.branch_name} · reorder at {item.reorder_point}</Text></View>
                    <Text style={styles.stockValue}>{item.current_stock} left</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                  </Pressable>
                </View>
              ))}
              {lowStock.length === 0 && <Text style={styles.clearStock}>Stock levels look healthy.</Text>}
            </View>
            <View style={styles.sectionHeader}>
              <View><Text style={styles.sectionTitle}>Recent sales</Text><Text style={styles.sectionCaption}>Latest activity in your workspace</Text></View>
            </View>
            <View style={[styles.listCard, !isDark && styles.lightCardBorder]}>
              {recentOrders.length ? recentOrders.map((order, index) => (
                <View key={order.id}>
                  {index > 0 && <View style={styles.divider} />}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`View sale ${order.reference_id || order.id.slice(0, 8)} in orders`}
                    onPress={() => router.push('/(tabs)/orders')}
                    style={({ pressed }) => [styles.orderRow, pressed && styles.rowPressed]}
                  >
                    <View style={[styles.orderIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="receipt-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
                    <View style={{ flex: 1 }}><Text style={styles.signalTitle}>{order.reference_id || `Sale ${order.id.slice(0, 8)}`}</Text><Text style={styles.signalCaption}>{orderCustomer(order.customer) || 'Walk-in customer'} · {order.status}</Text></View>
                    <Text style={styles.signalAmount}>{amount(order.total_amount, currency)}</Text>
                    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                  </Pressable>
                </View>
              )) : <View style={styles.chartEmpty}><Text style={styles.chartEmptyTitle}>No sales yet</Text><Text style={styles.chartEmptyCaption}>Completed sales will show up here.</Text></View>}
            </View>
            {(products.length > 0 || customers.length > 0) && (
              <>
                <View style={styles.sectionHeader}>
                  <View><Text style={styles.sectionTitle}>Customer & product highlights</Text><Text style={styles.sectionCaption}>Workspace-wide, last 30 days</Text></View>
                </View>
                <View style={[styles.listCard, !isDark && styles.lightCardBorder]}>
                  {products.slice(0, 3).map((product, index) => (
                    <View key={product.product_id}>
                      {index > 0 && <View style={styles.divider} />}
                      <Pressable accessibilityRole="button" accessibilityLabel={`View ${product.name} in catalog`} onPress={() => router.push({ pathname: '/(tabs)/products', params: { returnTo: 'home' } })} style={({ pressed }) => [styles.orderRow, pressed && styles.rowPressed]}><View style={[styles.orderIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name="cube-outline" size={17} color={iconTileColors.foreground(colors.primaryForeground)} /></View><View style={{ flex: 1 }}><Text style={styles.signalTitle}>{product.name}</Text><Text style={styles.signalCaption}>{product.units} units sold</Text></View><Text style={styles.signalAmount}>{amount(product.revenue, currency)}</Text><Ionicons name="chevron-forward" size={16} color={colors.muted} /></Pressable>
                    </View>
                  ))}
                  {customers.slice(0, 3).map((customer, index) => (
                    <View key={customer.id}>
                      {(products.length > 0 || index > 0) && <View style={styles.divider} />}
                      <Pressable accessibilityRole="button" accessibilityLabel={`View ${customer.name} in customers`} onPress={() => router.push('/workspace/customers')} style={({ pressed }) => [styles.orderRow, pressed && styles.rowPressed]}><View style={styles.customerAvatar}><Text style={styles.customerAvatarText}>{customer.name.slice(0, 1).toUpperCase()}</Text></View><View style={{ flex: 1 }}><Text style={styles.signalTitle}>{customer.name}</Text><Text style={styles.signalCaption}>Top customer</Text></View><Text style={styles.signalAmount}>{amount(customer.total_spent, currency)}</Text><Ionicons name="chevron-forward" size={16} color={colors.muted} /></Pressable>
                    </View>
                  ))}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
      {loading && <LoadingOverlay label="Loading your business activity" />}
    </SafeAreaView>
  );
}

function Metric({ label, value, icon, emphasized = false, isDark }: { label: string; value: string; icon: AppIconName; emphasized?: boolean; isDark: boolean }) {
  const iconTileColors = useIconTileColors();
  return (
    <View style={[styles.metric, emphasized && styles.metricEmphasized, !isDark && styles.lightCardBorder]}>
      <View style={[styles.metricIcon, { backgroundColor: iconTileColors.background(colors.primarySoft) }]}><Ionicons name={icon} size={16} color={iconTileColors.foreground(colors.primaryForeground)} /></View>
      <Text style={styles.metricLabel} numberOfLines={1}>{label}</Text>
      <Text style={styles.metricValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 65, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headingGroup: { flex: 1, marginLeft: 12 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.8, color: colors.primaryForeground },
  heading: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: 3 },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  logoAvatar: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: colors.primary, overflow: 'hidden' },
  avatarImage: { width: '100%', height: '100%', borderRadius: 999 },
  avatarText: { color: colors.primaryForeground, fontWeight: '700', fontSize: 16 },
  notificationButton: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.backgroundSecondary },
  notificationBadge: { position: 'absolute', top: 2, right: 2, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: colors.card, transform: [{ scale: 1.03 }] },
  notificationBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '700' },
  content: { padding: 16, gap: 12, paddingBottom: 34 },
  periods: { flexDirection: 'row', padding: 4, borderRadius: 14, backgroundColor: colors.primarySoft, gap: 2 },
  period: { flex: 1, minHeight: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  periodActive: { backgroundColor: colors.card, shadowColor: colors.primary, shadowOpacity: 0.08, shadowRadius: 5, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  periodActiveLight: { backgroundColor: colors.brandSurfaceSecondary },
  periodText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  periodTextActive: { color: colors.primaryForeground },
  periodTextActiveLight: { color: colors.primary },
  hero: { borderRadius: 22, backgroundColor: colors.brandCardSurface, borderWidth: 1, borderColor: colors.brandCardBorder, paddingHorizontal: 19, paddingVertical: 10, shadowColor: colors.brandCardSurface, shadowOpacity: 0.08, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 2 },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  heroDetails: { flex: 1, minWidth: 0 },
  heroLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  heroLabel: { color: colors.brandCardSecondary, fontSize: 13, fontWeight: '600' },
  darkHeroText: { color: '#000000' },
  heroAmountRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  heroValue: { flexShrink: 1, color: colors.brandCardText, fontSize: 31.35, fontWeight: '700', letterSpacing: -0.8 },
  heroCurrency: { fontSize: 29.7, fontWeight: '700' },
  amountToggle: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  heroIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.brandCardIconSurface, alignItems: 'center', justifyContent: 'center' },
  heroFooter: { marginTop: 8, borderTopWidth: 1, borderTopColor: colors.brandCardDivider, paddingTop: 8, flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  heroFootnote: { color: colors.brandCardSecondary, fontSize: 11, fontWeight: '500' },
  metricRow: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, minWidth: 0, minHeight: 102, borderRadius: 17, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 11 },
  lightCardBorder: { borderColor: 'rgba(0, 0, 0, 0.072)' },
  metricEmphasized: { flex: 1.24 },
  metricIcon: { width: 28, height: 28, borderRadius: 9, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  metricLabel: { fontSize: 10, color: colors.muted, marginTop: 9 },
  metricValue: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 4 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 7, marginBottom: -3 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  sectionCaption: { fontSize: 11, color: colors.muted, marginTop: 3 },
  chartCard: { minHeight: 150, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 15 },
  barPlot: { height: 122, position: 'relative', justifyContent: 'flex-end' },
  barGridLine: { position: 'absolute', left: 0, right: 0, borderTopWidth: 1, borderStyle: 'dashed', borderColor: colors.border },
  barRow: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 4, zIndex: 1 },
  barTrack: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '62%', backgroundColor: colors.primary, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  chartAxis: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 2, marginTop: 5 },
  chartAxisLabel: { fontSize: 9, color: colors.muted },
  chartEmpty: { flex: 1, minHeight: 118, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  chartEmptyTitle: { color: colors.text, fontSize: 13, fontWeight: '600', textAlign: 'center', marginTop: 8 },
  chartEmptyCaption: { color: colors.muted, fontSize: 11, textAlign: 'center', marginTop: 4 },
  signalCard: { borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14 },
  signalTop: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 10 },
  signalIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.warningSoft, alignItems: 'center', justifyContent: 'center' },
  signalTitle: { fontSize: 13, color: colors.text, fontWeight: '600' },
  signalCaption: { fontSize: 11, color: colors.muted, marginTop: 3 },
  signalAmount: { color: colors.text, fontSize: 13, fontWeight: '700' },
  divider: { height: 1, backgroundColor: colors.homeListDivider },
  rowPressed: { opacity: 0.72 },
  signalRow: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 10 },
  stockDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.danger },
  stockValue: { color: colors.danger, fontSize: 11, fontWeight: '700' },
  clearStock: { paddingVertical: 13, color: colors.muted, fontSize: 12 },
  listCard: { borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14 },
  orderRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10 },
  orderIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  customerAvatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  customerAvatarText: { color: colors.primaryForeground, fontSize: 14, fontWeight: '700' },
  errorCard: { minHeight: 230, borderRadius: 18, borderWidth: 1, borderColor: colors.dangerSoft, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', padding: 22 },
  errorTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 10 },
  errorText: { color: colors.muted, fontSize: 12, textAlign: 'center', lineHeight: 18, marginTop: 6 },
  retry: { marginTop: 16, paddingHorizontal: 18, height: 40, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: colors.onPrimary, fontSize: 13, fontWeight: '600' },
});
