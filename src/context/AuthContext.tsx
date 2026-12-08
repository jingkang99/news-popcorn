/**
 * 全局认证状态：Provider 持有 tokens/user，
 * 启动时从 localStorage 恢复会话，并用 refresh 接口验证/续期。
 */
import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import * as authApi from '../api/auth';
import {
  AuthError,
  type AuthTokens,
  type AuthUser,
  type LoginInput,
  type RegisterInput,
} from '../types/auth';
import { tokenStore, userStore } from '../utils/storage';

export interface AuthContextValue {
  user: AuthUser | null;
  isAuthenticated: boolean;
  /** 当前令牌；未登录为 null */
  tokens: AuthTokens | null;
  /** 启动时的会话恢复/验证是否仍在进行 */
  initializing: boolean;
  /** remember=false 时会话只保留在内存，不写入 localStorage */
  login: (input: LoginInput, remember?: boolean) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  logout: () => void;
  /**
   * 用 refresh_token 换取新 JWT 并更新会话。
   * 业务请求收到 401（JWT 过期）时调用后重试一次。
   */
  refreshSession: () => Promise<AuthTokens>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [tokens, setTokens] = useState<AuthTokens | null>(() => tokenStore.load());
  const [user, setUser] = useState<AuthUser | null>(() => userStore.load());
  const [initializing, setInitializing] = useState<boolean>(() => tokenStore.load() !== null);
  /** 登录时是否勾选了 Remember me；决定 refresh 后的新令牌是否落盘 */
  const rememberRef = useRef(true);
  /** tokens 的最新值镜像，供回调读取，避免闭包过期 */
  const tokensRef = useRef<AuthTokens | null>(tokens);
  tokensRef.current = tokens;

  // 启动时：有本地令牌则调 refresh 验证会话有效性并续期 JWT。
  // 网络错误（status=0，如离线/CORS）保留会话；服务器明确拒绝才清除。
  useEffect(() => {
    const saved = tokenStore.load();
    if (!saved) return;
    let cancelled = false;
    authApi
      .refreshTokens(saved)
      .then((fresh) => {
        if (cancelled) return;
        tokenStore.save(fresh);
        setTokens(fresh);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthError && err.status !== 0) {
          tokenStore.clear();
          userStore.clear();
          setTokens(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) setInitializing(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (input: LoginInput, remember = true) => {
    const fresh = await authApi.login(input);
    const nextUser: AuthUser = { account: input.identity.trim() };
    rememberRef.current = remember;
    if (remember) {
      tokenStore.save(fresh);
      userStore.save(nextUser);
    }
    setTokens(fresh);
    setUser(nextUser);
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    await authApi.register(input);
  }, []);

  const logout = useCallback(() => {
    tokenStore.clear();
    userStore.clear();
    setTokens(null);
    setUser(null);
  }, []);

  const refreshSession = useCallback(async (): Promise<AuthTokens> => {
    const current = tokensRef.current;
    if (!current) {
      throw new AuthError('No active session', 0, 'UNKNOWN');
    }
    const fresh = await authApi.refreshTokens(current);
    if (rememberRef.current) {
      tokenStore.save(fresh);
    }
    setTokens(fresh);
    return fresh;
  }, []);

  const value: AuthContextValue = {
    user,
    isAuthenticated: tokens !== null && user !== null,
    tokens,
    initializing,
    login,
    register,
    logout,
    refreshSession,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
