/**
 * Root component: auth gate.
 * - initializing: session restore/verification in progress
 * - signed in: NewsPage (financial headlines)
 * - signed out: AuthPage (Sign In / Sign Up tabs + Forgot Password)
 */
import { useAuth } from './hooks/useAuth';
import { AuthPage } from './pages/AuthPage';
import { NewsPage } from './pages/NewsPage';
import { isMockMode } from './utils/devMock';

export default function App() {
  const { isAuthenticated, initializing } = useAuth();

  if (initializing) {
    return (
      <div className="flex h-dvh items-center justify-center overflow-hidden text-sm text-[var(--neu-label)]">
        Restoring your session…
      </div>
    );
  }

  if (isAuthenticated || isMockMode()) {
    return <NewsPage />;
  }

  return <AuthPage />;
}
