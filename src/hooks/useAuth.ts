import { useContext } from 'react';
import { AuthContext, type AuthContextValue } from '../context/AuthContext';

/**
 * 对外暴露的认证 hook：
 *   const { user, isAuthenticated, login, register, logout } = useAuth();
 * 必须在 <AuthProvider> 内使用。
 */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within <AuthProvider>');
  }
  return ctx;
}
