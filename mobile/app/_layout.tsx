import React, { useEffect, useState } from 'react';
import { Redirect, router, Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import { Alert, Image, Platform, Pressable, StyleSheet, Text as NativeText, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useFonts, Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { AuthProvider, useAuth } from '../src/auth';
import { colors } from '../src/theme';
import { LoadingOverlay } from '../src/LoadingState';
import { PinKeypad } from '../src/PinKeypad';
import { ThemePreferenceProvider, useThemePreference } from '../src/ThemePreference';
import { loginPinStorageKey } from '../src/security';
import { AppText as Text, TypographyProvider, useTypographyReady } from '../src/Typography';
import { NetworkStatusBanner } from '../src/NetworkStatusBanner';
import { friendlyErrorMessage } from '../src/errorHandling';
import * as Notifications from 'expo-notifications';
import { registerPushNotifications } from '../src/pushNotifications';

let startupSplashDismissed = false;

function StartupSplash({ isDark }: { isDark: boolean }) {
  return (
    <>
      <StatusBar style="light" />
      <View style={styles.splash}>
        <Image source={require('../assets/stallo-splash.png')} style={styles.splashLogo} resizeMode="contain" />
      </View>
    </>
  );
}

function AuthGatePlaceholder() {
  return (
    <View style={[styles.root, styles.gatePlaceholder]}>
      <View style={styles.gateMark}>
        <Image source={require('../assets/stallo-mark.png')} style={styles.gateGlyph} resizeMode="contain" />
      </View>
    </View>
  );
}

function RootNavigator() {
  const { session, loading, authTransitioning, signOut, unlockedUserId, unlockDevice } = useAuth();
  const { preference, ready: themeReady } = useThemePreference();
  const typographyReady = useTypographyReady();
  const systemColorScheme = useColorScheme();
  const isDark = preference === 'dark' || (preference === 'system' && systemColorScheme === 'dark');
  const segments = useSegments();
  const inAuthGroup = segments[0] === '(auth)';
  const [splashVisible, setSplashVisible] = useState(() => !startupSplashDismissed);
  const [pinState, setPinState] = useState<{ userId: string; pin: string | null; ready: boolean; error: string | null } | null>(null);
  const [pinReload, setPinReload] = useState(0);
  const [pinCompletedFor, setPinCompletedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!session || unlockedUserId !== session.user.id) return;
    let active = true;
    let responseHandled = false;
    const openNotifications = () => {
      if (responseHandled) return;
      responseHandled = true;
      router.push('/notifications');
      void Notifications.clearLastNotificationResponseAsync().catch((error: unknown) => {
        console.error('Could not clear the handled notification response:', error);
      });
    };
    const responseSubscription = Notifications.addNotificationResponseReceivedListener(() => {
      openNotifications();
    });
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (active && response) openNotifications();
    }).catch((error: unknown) => {
      console.error('Could not read the last notification response:', error);
    });
    void registerPushNotifications().catch((error: unknown) => {
      console.error('Could not register push notifications:', error);
      if (active && !(error instanceof Error && error.message.startsWith('Set EXPO_PUBLIC_EAS_PROJECT_ID'))) {
        Alert.alert(
          'Push notifications unavailable',
          friendlyErrorMessage(error, 'We couldn’t enable push notifications. Please try again later.'),
        );
      }
    });
    return () => {
      active = false;
      responseSubscription.remove();
    };
  }, [session?.user.id, unlockedUserId]);

  useEffect(() => {
    if (!splashVisible) return;
    const timer = setTimeout(() => setSplashVisible(false), 3000);
    startupSplashDismissed = true;
    return () => clearTimeout(timer);
  }, [splashVisible]);

  useEffect(() => {
    if (authTransitioning) {
      startupSplashDismissed = true;
      setSplashVisible(false);
    }
  }, [authTransitioning]);

  useEffect(() => {
    const userId = session?.user.id;
    setPinCompletedFor((current) => current === userId ? current : null);
    if (!userId) {
      setPinState(null);
      return;
    }

    let active = true;
    setPinState({ userId, pin: null, ready: false, error: null });
    SecureStore.getItemAsync(loginPinStorageKey(userId)).then((pin) => {
      if (active) setPinState({ userId, pin, ready: true, error: null });
    }).catch((error: unknown) => {
      console.error('Could not load login PIN:', error);
      if (active) setPinState({ userId, pin: null, ready: true, error: 'Secure PIN storage is unavailable. Restart the app and try again.' });
    });
    return () => { active = false; };
  }, [session?.user.id, pinReload]);

  if (!typographyReady || (splashVisible && !authTransitioning)) return <StartupSplash isDark={isDark} />;
  if ((loading || !themeReady) && (session || !inAuthGroup)) {
    return <AuthGatePlaceholder />;
  }
  if (authTransitioning) {
    return <View style={styles.root}><LoadingOverlay label="Securing your account" /></View>;
  }
  if (!authTransitioning && !session && !inAuthGroup) return <Redirect href="/(auth)/login" />;
  if (!authTransitioning && session && inAuthGroup) return <Redirect href="/(tabs)" />;

  if (session && (!pinState || pinState.userId !== session.user.id || !pinState.ready)) {
    return <AuthGatePlaceholder />;
  }
  if (session && pinState?.error) {
    return (
      <View style={[styles.root, styles.securityError]}>
        <Text style={styles.errorTitle}>PIN storage unavailable</Text>
        <Text style={styles.errorText}>{pinState.error}</Text>
        <Pressable onPress={() => setPinReload((value) => value + 1)} style={styles.retry}>
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  if (session && pinState && unlockedUserId !== session.user.id && pinCompletedFor !== session.user.id) {
    const mode = pinState.pin ? 'verify' : 'setup';
    return (
      <PinKeypad
        mode={mode}
        confirmNewPin={false}
        title={mode === 'setup' ? 'Protect your account' : 'Welcome back'}
        description={mode === 'setup'
          ? 'Create a six-digit login PIN to secure this device.'
          : 'Enter your six-digit PIN to unlock your workspace.'}
        onVerify={async (pin) => pin === pinState.pin}
        onSet={async (pin) => {
          await SecureStore.setItemAsync(loginPinStorageKey(session.user.id), pin);
        }}
        onComplete={() => {
          setPinCompletedFor(session.user.id);
          unlockDevice(session.user.id);
        }}
        onForgot={async () => {
          const userId = session.user.id;
          try {
            await signOut();
            await SecureStore.deleteItemAsync(loginPinStorageKey(userId));
          } catch (error) {
            Alert.alert('Could not reset login PIN', friendlyErrorMessage(error, 'We couldn’t reset your login PIN. Please try again.'));
          }
        }}
      />
    );
  }

  return (
    <View style={styles.root}>
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
          animationDuration: 550,
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
          contentStyle: { backgroundColor: colors.background },
        }}
      />
    </View>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontError) console.error('Could not load Inter typography:', fontError);
  }, [fontError]);

  return (
    <SafeAreaProvider>
      <TypographyProvider loaded={fontsLoaded} ready={fontsLoaded || !!fontError}>
        <ThemePreferenceProvider>
          <View style={styles.root}>
            <StatusBar style="auto" />
            <NetworkStatusBanner />
            <AuthProvider>
              <RootNavigator />
            </AuthProvider>
          </View>
        </ThemePreferenceProvider>
      </TypographyProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  gatePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  gateMark: { width: 58, height: 58, borderRadius: 17, backgroundColor: colors.backgroundSecondary, borderWidth: 1, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  gateGlyph: { width: 38, height: 38, tintColor: colors.primary },
  splash: { flex: 1, backgroundColor: '#050914', alignItems: 'center', justifyContent: 'center' },
  splashLogo: { width: '95%', height: '95%' },
  securityError: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  errorTitle: { color: colors.text, fontSize: 19, fontWeight: '700' },
  errorText: { color: colors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 8 },
  retry: { backgroundColor: colors.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12, marginTop: 20 },
  retryText: { color: colors.onPrimary, fontWeight: '600' },
});
