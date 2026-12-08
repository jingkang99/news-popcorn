/**
 * 认证相关类型与错误契约。
 * 字段命名约定：对外（组件/hook）一律 camelCase；
 * 与 TrailBase API 交互的 snake_case 转换只在 api/ 层内部处理。
 */

/** 单页内的 Tab 标识 */
export type AuthTab = 'login' | 'register' | 'forgot';

/** 登录表单输入（identity = 邮箱或用户名，TrailBase login 字段为 email_or_username） */
export interface LoginInput {
  identity: string;
  password: string;
}

/** 注册表单输入（TrailBase register 要求 password_repeat） */
export interface RegisterInput {
  email: string;
  password: string;
  passwordRepeat: string;
}

/** 一次登录/刷新后持有的令牌三元组 */
export interface AuthTokens {
  /** 短效 JWT，调用业务 API 时作为 Bearer token */
  authToken: string;
  /** 长效不透明令牌，用于换取新的 authToken */
  refreshToken: string;
  /** CSRF 令牌（TrailBase 表单/cookie 流程使用，SPA 场景保留备用） */
  csrfToken: string;
}

/** 存 localStorage 的最小用户信息（account = 登录时用的邮箱或用户名） */
export interface AuthUser {
  account: string;
}

/**
 * API 层统一抛出的错误类型。
 * 组件层只需读取 message 展示，或按 code 做特殊分支。
 */
export type AuthErrorCode =
  | 'INVALID_CREDENTIALS' // 401：邮箱或密码错误
  | 'EMAIL_EXISTS' // 409：该邮箱已注册
  | 'MFA_REQUIRED' // 403 + mfa_token：需要两步验证
  | 'NETWORK' // fetch 本身失败（断网 / CORS / 服务器不可达）
  | 'SERVER' // 5xx
  | 'UNKNOWN'; // 其他

export class AuthError extends Error {
  constructor(
    message: string,
    /** HTTP 状态码；网络错误时为 0 */
    readonly status: number,
    readonly code: AuthErrorCode,
    /** 解析后的响应体（如有），便于调试与特殊分支 */
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}
