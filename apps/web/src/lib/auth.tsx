import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Api, ApiError, type AuthUser, type TenantInfo } from './api';

interface AuthState {
  ready: boolean;
  authed: boolean;
  setupRequired: boolean;
  user: AuthUser | null;
  tenant: TenantInfo | null;
  login: (payload: { email?: string; passphrase: string }) => Promise<void>;
  setupOwner: (payload: { business_name?: string; name?: string; email?: string; passphrase: string }) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);

  const refreshSession = useCallback(async () => {
    try {
      const me = await Api.me();
      setUser(me.user);
      setTenant(me.tenant);
      setSetupRequired(false);
    } catch (err) {
      setUser(null);
      setTenant(null);
      if (err instanceof ApiError && err.status === 401) {
        try {
          const setupRes = await Api.checkSetupRequired();
          setSetupRequired(Boolean(setupRes.setupRequired));
        } catch {
          setSetupRequired(false);
        }
      }
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(
    async (payload: { email?: string; passphrase: string }) => {
      await Api.login(payload);
      await refreshSession();
    },
    [refreshSession]
  );

  const setupOwner = useCallback(
    async (payload: { business_name?: string; name?: string; email?: string; passphrase: string }) => {
      await Api.setupOwner(payload);
      await refreshSession();
    },
    [refreshSession]
  );

  const logout = useCallback(async () => {
    try {
      await Api.logout();
    } catch {
      /* ignore network error on logout */
    }
    setUser(null);
    setTenant(null);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      ready,
      authed: user !== null,
      setupRequired,
      user,
      tenant,
      login,
      setupOwner,
      logout,
      refreshSession
    }),
    [ready, setupRequired, user, tenant, login, setupOwner, logout, refreshSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
