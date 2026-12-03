import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';

export type ThemePreference = 'light' | 'dark' | 'system';
const STORAGE_KEY = 'tapkobo-theme-preference';

const ThemePreferenceContext = createContext<{
  preference: ThemePreference;
  ready: boolean;
  setPreference: (preference: ThemePreference) => Promise<void>;
}>({
  preference: 'system',
  ready: false,
  setPreference: async () => {},
});

function applyAppearance(preference: ThemePreference) {
  Appearance.setColorScheme(preference === 'system' ? null : preference);
}

export function ThemePreferenceProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(STORAGE_KEY).then((value) => {
      const saved = value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
      if (!active) return;
      setPreferenceState(saved);
      applyAppearance(saved);
    }).catch((error) => {
      console.error('Could not load appearance preference:', error);
    }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, []);

  const setPreference = useCallback(async (next: ThemePreference) => {
    setPreferenceState(next);
    applyAppearance(next);
    await AsyncStorage.setItem(STORAGE_KEY, next);
  }, []);

  const value = useMemo(() => ({ preference, ready, setPreference }), [preference, ready, setPreference]);
  return <ThemePreferenceContext.Provider value={value}>{children}</ThemePreferenceContext.Provider>;
}

export const useThemePreference = () => useContext(ThemePreferenceContext);
