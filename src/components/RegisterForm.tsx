/**
 * Sign-up form: email + password + confirm password
 * (TrailBase register requires password_repeat).
 * On success it notifies the page layer, which shows a notice and
 * switches back to the sign-in view.
 * Note: TrailBase returns success for existing emails too (anti
 * enumeration), so the copy says "request submitted, check your email".
 */
import { useState, type FormEvent } from 'react';
import { Field } from './Field';
import { SubmitButton } from './SubmitButton';
import { useAuth } from '../hooks/useAuth';
import { AuthError } from '../types/auth';
import { validateEmail, validatePassword, validatePasswordConfirm } from '../utils/validate';

interface RegisterFormProps {
  /** Called after the sign-up request was submitted successfully */
  onRegistered: () => void;
}

export function RegisterForm({ onRegistered }: RegisterFormProps) {
  const { register } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [touched, setTouched] = useState({ email: false, password: false, repeat: false });
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const emailError = touched.email ? validateEmail(email) : null;
  const passwordError = touched.password ? validatePassword(password) : null;
  const repeatError = touched.repeat ? validatePasswordConfirm(password, repeat) : null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched({ email: true, password: true, repeat: true });
    setServerError(null);
    if (
      validateEmail(email) ||
      validatePassword(password) ||
      validatePasswordConfirm(password, repeat)
    ) {
      return;
    }

    setLoading(true);
    try {
      await register({ email: email.trim(), password, passwordRepeat: repeat });
      onRegistered();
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
        label="Email"
        type="email"
        autoComplete="email"
        placeholder="you@example.com"
        value={email}
        error={emailError}
        onChange={(e) => setEmail(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, email: true }))}
      />

      <Field
        label="Password"
        type="password"
        autoComplete="new-password"
        placeholder="At least 8 characters"
        value={password}
        error={passwordError}
        onChange={(e) => setPassword(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, password: true }))}
      />

      <Field
        label="Confirm Password"
        type="password"
        autoComplete="new-password"
        placeholder="Re-enter password"
        value={repeat}
        error={repeatError}
        onChange={(e) => setRepeat(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, repeat: true }))}
      />

      <div className="mt-2">
        <SubmitButton loading={loading}>Sign Up</SubmitButton>
      </div>

      <p className="mt-3 text-center text-xs text-[#9ca3af]">
        You&apos;ll need to verify your email before signing in
      </p>
    </form>
  );
}
