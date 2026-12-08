/**
 * Sign-in form: email + password, remember me, forgot-password link,
 * and OAuth placeholders.
 * - Live validation: after a field is blurred once, it re-validates on
 *   every keystroke.
 * - Server errors (401 etc.) show in a banner above the form.
 */
import { useState, type FormEvent } from 'react';
import { Field } from './Field';
import { SubmitButton } from './SubmitButton';
import { OAuthButtons } from './OAuthButtons';
import { useAuth } from '../hooks/useAuth';
import { AuthError } from '../types/auth';
import { validateEmailOrUsername, validatePassword } from '../utils/validate';

interface LoginFormProps {
  /** Switch to the forgot-password view */
  onForgot: () => void;
}

export function LoginForm({ onForgot }: LoginFormProps) {
  const { login } = useAuth();
  const [identity, setIdentity] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [touched, setTouched] = useState({ identity: false, password: false });
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Errors update live once the field has been touched
  const identityError = touched.identity ? validateEmailOrUsername(identity) : null;
  const passwordError = touched.password ? validatePassword(password) : null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched({ identity: true, password: true });
    setServerError(null);
    if (validateEmailOrUsername(identity) || validatePassword(password)) return;

    setLoading(true);
    try {
      await login({ identity: identity.trim(), password }, remember);
      // On success the AuthContext state changes and App shows the
      // signed-in view automatically.
    } catch (err) {
      setServerError(err instanceof AuthError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      {serverError && (
        <div
          role="alert"
          className="mb-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
        >
          {serverError}
        </div>
      )}

      <Field
        label="Email or Username"
        type="text"
        autoComplete="username"
        placeholder="you@example.com or username"
        value={identity}
        error={identityError}
        onChange={(e) => setIdentity(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, identity: true }))}
      />

      <Field
        label="Password"
        type="password"
        autoComplete="current-password"
        placeholder="Enter password"
        value={password}
        error={passwordError}
        onChange={(e) => setPassword(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, password: true }))}
      />

      <div className="mt-1 flex items-center justify-between">
        {/* The input covers the whole label (min-h-6 = 24px tap target)
            and stays invisible; the visible box is the adjacent span. */}
        <label className="relative flex min-h-6 cursor-pointer items-center gap-2 text-sm text-[var(--neu-label)]">
          <input
            type="checkbox"
            className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          <span className="neu-check">
            <svg
              viewBox="0 0 24 24"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 13l4 4L19 7" />
            </svg>
          </span>
          Remember me
        </label>
        <button
          type="button"
          onClick={onForgot}
          className="inline-flex min-h-6 items-center text-sm text-[var(--neu-label)] transition hover:text-[#374151] hover:underline"
        >
          Forgot password?
        </button>
      </div>

      <div className="mt-4">
        <SubmitButton loading={loading}>Sign In</SubmitButton>
      </div>

      <OAuthButtons />
    </form>
  );
}
