import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Pressable, StyleSheet, View } from 'react-native';
import { Tabs } from 'expo-router';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon as Ionicons } from '../../src/AppIcon';
import { AppText as Text } from '../../src/Typography';
import { colors, useIconTileColors } from '../../src/theme';
import { getNativeWorkspace } from '../../src/workspace';
import { useAuth } from '../../src/auth';
import { supabase } from '../../src/supabase';
import { friendlyErrorMessage } from '../../src/errorHandling';

const tabIcons = {
  index: 'home',
  pos: 'scan',
  wallet: 'wallet',
  orders: 'receipt',
  more: 'ellipsis-horizontal',
} as const;
const tabItemScale = 1.03;

function isFutureJwtError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === 'PGRST303' || candidate.message?.toLowerCase().includes('jwt issued at future') === true;
}

function errorMessage(error: unknown) {
  return friendlyErrorMessage(error, 'We couldn’t check wallet access. Please try again.');
}

function AnimatedTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const iconTileColors = useIconTileColors();
  const [barWidth, setBarWidth] = useState(0);
  const indicatorX = useRef(new Animated.Value(0)).current;
  const visibleRoutes = state.routes.filter((route) => {
    const options = descriptors[route.key].options;
    if (route.name === 'products') return false;
    if (route.name === 'wallet' && 'href' in options && options.href === null) return false;
    return true;
  });
  const focusedRoute = state.routes[state.index];
  const focusedIndex = visibleRoutes.findIndex((route) => route.key === focusedRoute?.key);
  const tabWidth = barWidth / visibleRoutes.length;
  const indicatorWidth = Math.min(54, tabWidth - 16);
  const indicatorInset = (tabWidth - indicatorWidth) / 2;

  useEffect(() => {
    if (!barWidth) return;
    Animated.spring(indicatorX, {
      toValue: Math.max(focusedIndex, 0) * tabWidth + indicatorInset,
      damping: 20,
      stiffness: 155,
      mass: 0.75,
      useNativeDriver: true,
    }).start();
  }, [barWidth, focusedIndex, indicatorInset, indicatorX, tabWidth]);

  if (focusedRoute?.name === 'products') return null;

  return (
    <View
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
      style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10) }]}
    >
      {tabWidth > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.indicator,
            {
              width: indicatorWidth,
              backgroundColor: iconTileColors.background(colors.primarySoft),
              transform: [{ translateX: indicatorX }],
            },
          ]}
        />
      )}
      {visibleRoutes.map((route) => {
        const { options } = descriptors[route.key];
        const focused = focusedRoute?.key === route.key;
        const label = typeof options.title === 'string' ? options.title : route.name;
        const iconName = tabIcons[route.name as keyof typeof tabIcons];
        const color = focused ? iconTileColors.foreground(colors.primaryForeground) : colors.muted;
        const onPress = () => {
          const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
        };
        const onLongPress = () => navigation.emit({ type: 'tabLongPress', target: route.key });

        return (
          <Pressable
            key={route.key}
            accessibilityRole="button"
            accessibilityState={focused ? { selected: true } : {}}
            accessibilityLabel={options.tabBarAccessibilityLabel}
            testID={options.tabBarButtonTestID}
            onPress={onPress}
            onLongPress={onLongPress}
            style={styles.tab}
          >
            <Ionicons name={iconName} size={21 * tabItemScale} color={color} />
            <Text style={[styles.label, focused && styles.labelFocused]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TabLayout() {
  const { user } = useAuth();
  const [canViewWallet, setCanViewWallet] = useState(false);

  useEffect(() => {
    let active = true;
    const checkWalletAccess = async () => {
      if (!user) {
        setCanViewWallet(false);
        return;
      }
      try {
        const loadAccess = async () => {
          const workspace = await getNativeWorkspace(user.id);
          if (!workspace.organizationId) return false;
          const { data, error } = await supabase.rpc('has_org_permission', {
            _user_id: user.id,
            _organization_id: workspace.organizationId,
            _area: 'wallet',
            _action: 'view',
          });
          if (error) throw error;
          return data === true;
        };
        let allowed: boolean;
        try {
          allowed = await loadAccess();
        } catch (error) {
          if (!isFutureJwtError(error)) throw error;
          const { data, error: refreshError } = await supabase.auth.refreshSession();
          if (refreshError) throw refreshError;
          if (!data.session) throw error;
          allowed = await loadAccess();
        }
        if (active) setCanViewWallet(allowed);
      } catch (error) {
        console.warn('Could not check wallet access:', error);
        if (active) {
          setCanViewWallet(false);
          Alert.alert(
            'Wallet access unavailable',
            isFutureJwtError(error)
              ? 'Your session token is ahead of the server clock. We refreshed it, but the check still failed. Sign out and back in, then try again.'
              : errorMessage(error),
          );
        }
      }
    };
    void checkWalletAccess();
    return () => { active = false; };
  }, [user?.id]);

  return (
    <Tabs
      tabBar={(props) => <AnimatedTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        animation: 'shift',
        transitionSpec: { animation: 'timing', config: { duration: 275 } },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="pos" options={{ title: 'Sell' }} />
      <Tabs.Screen name="wallet" options={{ title: 'Wallet', href: canViewWallet ? undefined : null }} />
      <Tabs.Screen name="orders" options={{ title: 'Sales' }} />
      <Tabs.Screen name="products" options={{ href: null }} />
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  indicator: {
    position: 'absolute',
    top: 10,
    left: 0,
    height: 30,
    borderRadius: 17,
    backgroundColor: colors.primarySoft,
  },
  tab: {
    zIndex: 1,
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    transform: [{ translateY: 10 }],
  },
  label: {
    color: colors.muted,
    fontSize: 11 * tabItemScale,
    fontWeight: '500',
  },
  labelFocused: {
    color: colors.primaryForeground,
    fontWeight: '600',
  },
});
