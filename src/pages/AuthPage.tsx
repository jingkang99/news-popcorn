/**
 * Auth page container: fixed-height neumorphic card hosting the
 * Sign In / Sign Up segmented tabs, with Forgot Password reached via
 * the link inside the sign-in form. The card height never changes
 * when switching views, so nothing below it jumps.
 */
import { useState } from 'react';
import { LoginForm } from '../components/LoginForm';
import { RegisterForm } from '../components/RegisterForm';
import { ForgotPasswordForm } from '../components/ForgotPasswordForm';
import type { AuthTab } from '../types/auth';

export function AuthPage() {
  const [view, setView] = useState<AuthTab>('login');
  const [notice, setNotice] = useState<string | null>(null);

  function switchTo(next: AuthTab) {
    setView(next);
    setNotice(null);
  }

  return (
    <div className="flex h-dvh flex-col items-center justify-center overflow-hidden px-4 py-4 sm:py-10">
      <h1 className="font-display mb-3 text-center text-2xl uppercase tracking-wide text-[#374151] sm:mb-5 sm:text-5xl">
        JK Popcorn
      </h1>
      <div
        className="neu-scroll neu-card flex w-full max-w-[420px] flex-col overflow-y-auto overscroll-contain p-4 sm:h-[560px] sm:max-h-[calc(100dvh-8rem)] sm:p-8"
        style={{ maxHeight: 'calc(100dvh - 5rem)' }}
      >
        {notice && (
          <div
            role="status"
            className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700"
          >
            {notice}
          </div>
        )}

        {view !== 'forgot' ? (
          <div className="neu-seg mb-6" role="tablist" aria-label="Authentication">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'login'}
              data-active={view === 'login'}
              className="neu-seg-item"
              onClick={() => switchTo('login')}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'register'}
              data-active={view === 'register'}
              className="neu-seg-item"
              onClick={() => switchTo('register')}
            >
              Sign Up
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => switchTo('login')}
            className="mb-5 inline-flex min-h-6 self-start items-center text-sm text-[var(--neu-label)] transition hover:text-[#374151] hover:underline"
          >
            ← Back
          </button>
        )}

        <div className="flex-1">
          {view === 'login' && <LoginForm onForgot={() => switchTo('forgot')} />}
          {view === 'register' && (
            <RegisterForm
              onRegistered={() => {
                setNotice('Sign-up request submitted. Please check your email to verify your account, then sign in.');
                setView('login');
              }}
            />
          )}
          {view === 'forgot' && <ForgotPasswordForm onBack={() => switchTo('login')} />}
        </div>
      </div>
    </div>
  );
}
