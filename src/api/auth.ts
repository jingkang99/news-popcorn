/**
 * TrailBase 认证 API（http://158.101.23.9:8001）。
 * 每个函数对应一个端点；snake_case ↔ camelCase 的转换只发生在这一层。
 *
 * 端点契约（依据 trailbase.io OpenAPI，2026-12 核实）：
 *  - POST /api/auth/v1/register  body: { email, password, password_repeat }
 *      成功或邮箱已存在均返回 303（防用户枚举）；424 = 验证邮件发送失败
 *  - POST /api/auth/v1/login     body: { email_or_username, password }
 *      200 → { auth_token, refresh_token, csrf_token }；401 = 凭据错误；403 = 需 MFA
 *  - POST /api/auth/v1/refresh   body: { refresh_token }
 *      200 → { auth_token, csrf_token }（不含新的 refresh_token，需保留原值）
 */
import { apiFetch } from './client';
import type { AuthTokens, LoginInput, RegisterInput } from '../types/auth';

/** TrailBase login 200 响应体（snake_case） */
interface LoginResponse {
  auth_token: string;
  refresh_token: string;
  csrf_token: string;
}

/** TrailBase refresh 200 响应体（snake_case） */
interface RefreshResponse {
  auth_token: string;
  csrf_token: string;
}

/**
 * 注册新用户。
 * 注意：TrailBase 对"邮箱已存在"同样返回成功（303），
 * 因此本函数 resolve 不代表账号一定是新建的；
 * 带邮箱的账号需通过验证邮件确认后才能登录。
 */
export async function register(input: RegisterInput): Promise<void> {
  await apiFetch<void>('/api/auth/v1/register', {
    method: 'POST',
    // 303 成功跳转需要以 manual 模式捕获，见 client.ts
    redirect: 'manual',
    body: {
      email: input.email,
      password: input.password,
      password_repeat: input.passwordRepeat,
    },
  });
}

/** 邮箱/用户名 + 密码登录，成功返回令牌三元组；失败抛 AuthError(401)。 */
export async function login(input: LoginInput): Promise<AuthTokens> {
  const data = await apiFetch<LoginResponse>('/api/auth/v1/login', {
    method: 'POST',
    body: {
      email_or_username: input.identity,
      password: input.password,
    },
  });
  return {
    authToken: data.auth_token,
    refreshToken: data.refresh_token,
    csrfToken: data.csrf_token,
  };
}

/**
 * 用 refresh_token 换取新的 auth_token。
 * refresh 响应不签发新的 refresh_token，因此沿用传入值。
 */
export async function refreshTokens(current: AuthTokens): Promise<AuthTokens> {
  const data = await apiFetch<RefreshResponse>('/api/auth/v1/refresh', {
    method: 'POST',
    body: { refresh_token: current.refreshToken },
  });
  return {
    authToken: data.auth_token,
    csrfToken: data.csrf_token,
    refreshToken: current.refreshToken,
  };
}

/**
 * 忘记密码：请求发送密码重置邮件。
 *
 * TODO: 占位实现（按确认的方案，UI 先上、接口后接）。
 * 接入时对应 OpenAPI 中的 reset_password_request_handler，
 * 预期形如：
 *   await apiFetch('/api/auth/v1/password_reset/request', {
 *     method: 'POST',
 *     body: { email },
 *   });
 * 确切路径与请求体需在接入前以 OpenAPI 页面为准核实。
 */
export async function requestPasswordReset(email: string): Promise<void> {
  void email; // TODO: 接入真实 API 后移除
  // 占位：模拟一次网络往返，让 UI 的 loading/成功态可以正常演练
  await new Promise((resolve) => setTimeout(resolve, 500));
}
