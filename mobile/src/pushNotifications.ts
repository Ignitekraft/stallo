import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { supabase } from './supabase';

let registeredToken: string | null = null;
let registrationInFlight: Promise<string | null> | null = null;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

function getProjectId() {
  return process.env.EXPO_PUBLIC_EAS_PROJECT_ID
    || Constants.easConfig?.projectId
    || Constants.expoConfig?.extra?.eas?.projectId
    || null;
}

export async function registerPushNotifications() {
  if (Platform.OS === 'web') return null;
  if (registrationInFlight) return registrationInFlight;

  registrationInFlight = (async () => {
    const projectId = getProjectId();
    if (!projectId) {
      throw new Error('Set EXPO_PUBLIC_EAS_PROJECT_ID to enable push notifications.');
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#00FEE0',
      });
    }

    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) {
      permission = await Notifications.requestPermissionsAsync();
    }
    if (!permission.granted) return null;

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (registeredToken && registeredToken !== token) {
      const { error: unregisterError } = await supabase.rpc('unregister_push_device_token', {
        _expo_push_token: registeredToken,
      });
      if (unregisterError) throw unregisterError;
      registeredToken = null;
    }
    const { error } = await supabase.rpc('register_push_device_token', {
      _expo_push_token: token,
      _platform: Platform.OS,
    });
    if (error) throw error;

    registeredToken = token;
    return token;
  })();

  try {
    return await registrationInFlight;
  } finally {
    registrationInFlight = null;
  }
}

export async function unregisterPushNotifications() {
  if (!registeredToken) return;

  const { error } = await supabase.rpc('unregister_push_device_token', {
    _expo_push_token: registeredToken,
  });
  if (error) throw error;
  registeredToken = null;
}
