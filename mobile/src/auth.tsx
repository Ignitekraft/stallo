import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { unregisterPushNotifications } from './pushNotifications';

let runtimeUnlockedUserId: string | null = null;

const AuthContext = createContext<{ session: Session | null; user: User | null; loading: boolean; authTransitioning: boolean; unlockedUserId: string | null; unlockDevice: (userId: string) => void; refreshSession: () => Promise<void>; signInWithPassword: (credentials: { email: string; password: string }) => Promise<void>; signOut: () => Promise<void> }>({
  session: null,
  user: null,
  loading: true,
  authTransitioning: false,
  unlockedUserId: null,
  unlockDevice: () => {},
  refreshSession: async () => {},
  signInWithPassword: async () => {},
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [authTransitioning, setAuthTransitioning] = useState(false);
  const [unlockedUserId, setUnlockedUserId] = useState<string | null>(() => runtimeUnlockedUserId);

  useEffect(() => {
    const userId = session?.user.id ?? null;
    if (!userId && loading) return;
    if (runtimeUnlockedUserId !== userId) runtimeUnlockedUserId = null;
    setUnlockedUserId(runtimeUnlockedUserId);
  }, [loading, session?.user.id]);

  const unlockDevice = useCallback((userId: string) => {
    runtimeUnlockedUserId = userId;
    setUnlockedUserId(userId);
  }, []);

  useEffect(() => {
    let active = true;
    let authEventObserved = false;
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      authEventObserved = true;
      if (!active) return;
      if (runtimeUnlockedUserId !== (nextSession?.user.id ?? null)) runtimeUnlockedUserId = null;
      setSession(nextSession);
      setUnlockedUserId(runtimeUnlockedUserId);
      setLoading(false);
    });
    supabase.auth.getSession().then(({ data: sessionData, error }) => {
      if (!active || authEventObserved) return;
      if (error) {
        console.error('Could not restore auth session:', error);
      } else {
        setSession(sessionData.session);
      }
      setLoading(false);
    }).catch((error: unknown) => {
      if (!active || authEventObserved) return;
      console.error('Could not restore auth session:', error);
      setLoading(false);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  return (
    <AuthContext.Provider value={{
      session,
      user: session?.user ?? null,
      loading,
      authTransitioning,
      unlockedUserId,
      unlockDevice,
      refreshSession: async () => {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        setSession(data.session);
      },
      signInWithPassword: async (credentials) => {
        setAuthTransitioning(true);
        try {
          const { data, error } = await supabase.auth.signInWithPassword(credentials);
          if (error) throw error;
          setSession(data.session);
          await new Promise((resolve) => setTimeout(resolve, 350));
        } finally {
          setAuthTransitioning(false);
        }
      },
      signOut: async () => {
        setAuthTransitioning(true);
        try {
          try {
            await unregisterPushNotifications();
          } catch (error) {
            console.error('Could not unregister push notifications before sign-out:', error);
          }
          const { error } = await supabase.auth.signOut();
          if (error) throw error;
          runtimeUnlockedUserId = null;
          setSession(null);
          setUnlockedUserId(null);
          await new Promise((resolve) => setTimeout(resolve, 350));
        } finally {
          setAuthTransitioning(false);
        }
      },
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
