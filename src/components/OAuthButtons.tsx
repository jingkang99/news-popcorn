/**
 * OAuth provider buttons — UI only for now.
 *
 * TODO: wire these to TrailBase OAuth when providers are configured:
 *   window.location.href = `${BASE_URL}/api/auth/v1/oauth/google/login`
 *   window.location.href = `${BASE_URL}/api/auth/v1/oauth/apple/login`
 * (plus PKCE challenge/verifier handling per the auth code flow docs)
 */

export function OAuthButtons() {
  return (
    <div className="mt-7">
      <p className="text-center text-sm text-[var(--neu-label)]">or sign in with</p>
      <div className="mt-4 flex items-center justify-center gap-5">
        <button
          type="button"
          className="neu-circle"
          aria-label="Continue with Google"
          title="Google (coming soon)"
        >
          <GoogleIcon />
        </button>
        <button
          type="button"
          className="neu-circle"
          aria-label="Continue with Apple"
          title="Apple (coming soon)"
        >
          <AppleIcon />
        </button>
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .533 5.333.533 12S5.867 24 12.48 24c3.52 0 6.187-1.173 8.213-3.253 2.053-2.053 2.693-4.987 2.693-7.333 0-.72-.053-1.44-.16-2.027l-10.746-.001z" />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}
