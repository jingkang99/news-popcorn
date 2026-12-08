/**
 * localStorage 封装：登录态持久化。
 * 所有读写都做了防御：JSON 解析失败自动清理坏数据，
 * 隐私模式/配额异常时静默降级（不阻塞主流程）。
 */
import type { AuthTokens, AuthUser } from '../types/auth';

const TOKENS_KEY = 'news-pops.auth.tokens';
const USER_KEY = 'news-pops.auth.user';

function safeRead<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    // 数据损坏（非 JSON / 结构不符），直接清掉避免反复出错
    localStorage.removeItem(key);
    return null;
  }
}

function safeWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage 满 / 隐私模式：忽略，登录态仅存在于内存
  }
}

/** 令牌存取 */
export const tokenStore = {
  load(): AuthTokens | null {
    const t = safeRead<AuthTokens>(TOKENS_KEY);
    // 结构校验：三个字段都必须是字符串才认
    if (
      t &&
      typeof t.authToken === 'string' &&
      typeof t.refreshToken === 'string' &&
      typeof t.csrfToken === 'string'
    ) {
      return t;
    }
    localStorage.removeItem(TOKENS_KEY);
    return null;
  },
  save(tokens: AuthTokens): void {
    safeWrite(TOKENS_KEY, tokens);
  },
  clear(): void {
    localStorage.removeItem(TOKENS_KEY);
  },
};

/** 用户信息存取 */
export const userStore = {
  load(): AuthUser | null {
    const u = safeRead<AuthUser>(USER_KEY);
    if (u && typeof u.account === 'string') return u;
    localStorage.removeItem(USER_KEY);
    return null;
  },
  save(user: AuthUser): void {
    safeWrite(USER_KEY, user);
  },
  clear(): void {
    localStorage.removeItem(USER_KEY);
  },
};
