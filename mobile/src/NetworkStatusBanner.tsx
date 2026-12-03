import React, { useEffect, useState } from 'react';
import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from 'expo-network';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon } from './AppIcon';
import { AppText as Text } from './Typography';
import { colors } from './theme';
import { StyleSheet, View } from 'react-native';

export function NetworkStatusBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let active = true;
    const updateStatus = (state: NetworkState) => {
      if (active) setOffline(state.isConnected === false || state.isInternetReachable === false);
    };
    const subscription = addNetworkStateListener(updateStatus);
    getNetworkStateAsync().then(updateStatus).catch((error: unknown) => {
      if (active) console.warn('Could not check network status:', error);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  if (!offline) return null;

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View accessibilityRole="alert" style={styles.banner}>
        <AppIcon name="cloud-offline-outline" size={19} color={colors.warning} />
        <View style={styles.copy}>
          <Text style={styles.title}>You’re offline</Text>
          <Text style={styles.description}>Some features may be unavailable until you reconnect.</Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { backgroundColor: colors.warningSoft },
  banner: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  copy: { flex: 1 },
  title: { color: colors.text, fontSize: 13, fontWeight: '700' },
  description: { color: colors.secondaryText, fontSize: 11, marginTop: 2 },
});
