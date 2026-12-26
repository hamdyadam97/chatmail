import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authApi, isApprovalChallenge, isMfaChallenge, setAccessToken, type LoginCodeSendOptions, type User } from '../../shared/api';
import { disablePush } from '../notifications/push';

export type AuthStatus = 'booting' | 'authenticated' | 'guest';

export type LoginResult =
  | { ok: true }
  | { ok: false; mfaToken: string }
  /** متصفح جديد: الكود عند مسؤول النظام. */
  | { ok: false; approvalToken: string; sendOptions: LoginCodeSendOptions };

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  /** On MFA challenge returns the mfa_token needed for verifyMfa. */
  login: (username: string, password: string) => Promise<LoginResult>;
  verifyMfa: (mfaToken: string, otp: string) => Promise<LoginResult>;
  submitLoginCode: (approvalToken: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  changeOwnPassword: (oldPassword: string, newPassword: string, opts?: { keepForcedScreen?: boolean }) => Promise<void>;
  finishPasswordChange: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('booting');
  const [user, setUser] = useState<User | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Restore the session from the httpOnly refresh cookie; the access
        // token itself is never persisted client-side.
        await authApi.refresh();
        const currentUser = await authApi.me();
        if (cancelled) return;
        setUser(currentUser);
        setStatus('authenticated');
      } catch {
        if (cancelled) return;
        setAccessToken(null);
        setStatus('guest');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** بعد الدخول: رد الدخول فيه الاسم بس، فبنجيب بيانات «أنا» كاملة (قسم الإدارة،
   *  أنواع الطلبات، شعار المعهد…) قبل ما الشاشة تترسم — من غيرها كانت تظهر بعد تحديث الصفحة بس. */
  const enter = useCallback(async (access: string, fallback: User) => {
    // حساب تاني في نفس المتصفح ما يشوفش حاجة من كاش اللي قبله (صلاحيات «متابعة الفروع» وغيرها).
    queryClient.clear();
    setAccessToken(access);
    const full = await authApi.me().catch(() => fallback);
    setUser(full);
    setStatus('authenticated');
  }, [queryClient]);

  const login = useCallback(async (username: string, password: string): Promise<LoginResult> => {
    const result = await authApi.login(username, password);
    if (isMfaChallenge(result)) return { ok: false, mfaToken: result.mfa_token };
    if (isApprovalChallenge(result)) return { ok: false, approvalToken: result.approval_token, sendOptions: result.send_options ?? { sessions: false } };
    await enter(result.access, result.user);
    return { ok: true };
  }, [enter]);

  const verifyMfa = useCallback(async (mfaToken: string, otp: string): Promise<LoginResult> => {
    const result = await authApi.verifyMfa(mfaToken, otp);
    if (isApprovalChallenge(result)) return { ok: false, approvalToken: result.approval_token, sendOptions: result.send_options ?? { sessions: false } };
    await enter(result.access, result.user);
    return { ok: true };
  }, [enter]);

  const submitLoginCode = useCallback(async (approvalToken: string, code: string) => {
    const result = await authApi.loginCode(approvalToken, code);
    await enter(result.access, result.user);
  }, [enter]);

  const logout = useCallback(async () => {
    // هذا المتصفح لا يستقبل إشعارات الحساب بعد الخروج (جهاز مشترك).
    await disablePush().catch(() => undefined);
    try {
      await authApi.logout();
    } catch {
      // Best effort — the refresh cookie is cleared server-side anyway.
    } finally {
      setAccessToken(null);
      setUser(null);
      setStatus('guest');
      queryClient.clear();
    }
  }, [queryClient]);

  const finishPasswordChange = useCallback(() => {
    setUser((prev) => (prev ? { ...prev, must_change_password: false } : prev));
  }, []);

  /** `keepForcedScreen`: the forced screen stays up to confirm the change
   *  (the user then closes it with finishPasswordChange). */
  const changeOwnPassword = useCallback(
    async (oldPassword: string, newPassword: string, opts?: { keepForcedScreen?: boolean }) => {
      await authApi.changePassword(oldPassword, newPassword);
      if (!opts?.keepForcedScreen) finishPasswordChange();
    },
    [finishPasswordChange],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, login, verifyMfa, submitLoginCode, logout, changeOwnPassword, finishPasswordChange }),
    [status, user, login, verifyMfa, submitLoginCode, logout, changeOwnPassword, finishPasswordChange],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
