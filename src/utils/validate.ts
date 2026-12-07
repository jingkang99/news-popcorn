/**
 * Pure form validators: return an error message, or null when valid.
 * Components call these on blur / change for live feedback.
 */

/** Common email regex: local part @ domain . TLD of at least 2 chars, no whitespace */
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export const MIN_PASSWORD_LENGTH = 8;

export function validateEmail(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Email is required';
  if (!EMAIL_RE.test(v)) return 'Invalid email address (e.g. you@example.com)';
  return null;
}

export function validatePassword(value: string): string | null {
  if (!value) return 'Password is required';
  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  return null;
}

export function validatePasswordConfirm(password: string, repeat: string): string | null {
  if (!repeat) return 'Please confirm your password';
  if (password !== repeat) return 'Passwords do not match';
  return null;
}
