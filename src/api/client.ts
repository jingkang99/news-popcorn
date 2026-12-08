/**
 * fetch 封装：项目中唯一直接调用 fetch 的地方。
 * 职责：
 *  1. 拼接 baseURL（来自 .env 的 VITE_AUTH_BASE_URL）
 *  2. JSON 序列化 / 反序列化
 *  3. 把 HTTP 状态码统一映射为 AuthError（错误映射集中在此，方便扩展）
 */
import { AuthError, type AuthErrorCode } from '../types/auth';

export const BASE_URL: string =
  import.meta.env.VITE_AUTH_BASE_URL ?? 'http://158.101.23.9:8001';

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** 请求体对象，自动 JSON.stringify；GET 请留空 */
  body?: unknown;
  /** 提供后自动附加 Authorization: Bearer <token> */
  token?: string | null;
  /**
   * register 成功时 TrailBase 返回 303，需传 'manual'
   * 才能以 opaqueredirect 形式识别为成功（fetch 默认会自动跟随跳转）。
   */
  redirect?: RequestRedirect;
  signal?: AbortSignal;
}

/**
 * HTTP 状态码 → 用户可读文案 + 错误码。
 * 需求映射：401 → "邮箱或密码错误"；409 → "该邮箱已注册"。
 * 注意：TrailBase register 对"已存在邮箱"也返回 303（防用户枚举），
 * 409 映射保留以兼容其他部署/未来版本。
 */
function mapStatus(status: number, body: unknown): { code: AuthErrorCode; message: string } {
  switch (status) {
    case 401:
      return { code: 'INVALID_CREDENTIALS', message: 'Invalid email/username or password' };
    case 409:
      return { code: 'EMAIL_EXISTS', message: 'This email is already registered' };
    case 403: {
      // TrailBase login 403 = 登录成功但需要 MFA（响应体含 mfa_token）
      const needsMfa =
        typeof body === 'object' && body !== null && 'mfa_token' in (body as object);
      return needsMfa
        ? {
            code: 'MFA_REQUIRED',
            message: 'Two-factor authentication (MFA) is enabled on this account and is not supported here',
          }
        : { code: 'UNKNOWN', message: 'You do not have permission to perform this action' };
    }
    default:
      if (status >= 500) {
        return { code: 'SERVER', message: 'Server is busy. Please try again later' };
      }
      return { code: 'UNKNOWN', message: `Request failed (${status}). Please try again later` };
  }
}

/** 安全解析响应体：JSON 优先，失败则退回原始文本 */
async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * 发起 API 请求。成功返回解析后的响应体（可能为 null/undefined）；
 * 失败抛出 AuthError（message 即可直接展示给用户）。
 */
export async function apiFetch<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: opts.redirect ?? 'follow',
      signal: opts.signal,
    });
  } catch (err) {
    // 主动 abort 原样上抛，由调用方决定如何处理
    if ((err as Error)?.name === 'AbortError') throw err;
    // 断网、CORS 拦截、DNS 失败等都会落到这里
    throw new AuthError('Unable to connect to the server. Please check your network', 0, 'NETWORK');
  }

  // redirect:'manual' 时 3xx 表现为 opaqueredirect（status=0），视为成功。
  // TrailBase register 的成功与"邮箱已存在"都走 303，客户端无法也无需区分。
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    return undefined as T;
  }

  const body = await parseBody(res);

  if (!res.ok) {
    const { code, message } = mapStatus(res.status, body);
    throw new AuthError(message, res.status, code, body);
  }

  return body as T;
}
