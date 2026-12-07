/**
 * Forgot-password form (placeholder version):
 * submits to requestPasswordReset (currently a stub — see the TODO in
 * api/auth.ts). On success it shows anti-enumeration copy.
 */
import { useState, type FormEvent } from 'react';
import { Field } from './Field';
import { SubmitButton } from './SubmitButton';
import { requestPasswordReset } from '../api/auth';
import { AuthError } from '../types/auth';
import { validateEmail } from '../utils/validate';

interface ForgotPasswordFormProps {
  /** Return to the sign-in view */
  onBack: () => void;
}

export function ForgotPasswordForm({ onBack }: ForgotPasswordFormProps) {
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const emailError = touched ? validateEmail(email) : null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setServerError(null);
    if (validateEmail(email)) return;

    setLoading(true);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (err) {
      setServerError(err instanceof AuthError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <div className="space-y-5 pt-2 text-center">
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
        >
          If this email is registered, a password reset link has been sent. Please check your
          inbox (and spam folder).
        </div>
        <button
          type="button"
          onClick={onBack}
          className="w-full rounded-full border border-[#c3cbd6] px-4 py-2.5 text-sm font-medium text-[#4b5563] transition hover:bg-white/40"
        >
          Back to sign in
        </button>
      </div>
    );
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

      <p className="mb-4 text-sm leading-relaxed text-[var(--neu-label)]">
        Enter your account email and we&apos;ll send you a password reset link.
      </p>

      <Field
        label="Email"
        type="email"
        autoComplete="email"
        placeholder="you@example.com"
        value={email}
        error={emailError}
        onChange={(e) => setEmail(e.target.value)}
        onBlur={() => setTouched(true)}
      />

      <div className="mt-2">
        <SubmitButton loading={loading}>Send Reset Link</SubmitButton>
      </div>

      <button
        type="button"
        onClick={onBack}
        className="mt-4 inline-flex min-h-6 w-full items-center justify-center text-center text-sm text-[var(--neu-label)] transition hover:text-[#374151] hover:underline"
      >
        Back to sign in
      </button>
    </form>
  );
}
