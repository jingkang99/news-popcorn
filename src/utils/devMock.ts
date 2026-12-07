/**
 * DEV-only preview affordance for the news list.
 *
 * Enabled with ?mock=1 or #mock in the URL; renders sample headlines
 * without a backend. `import.meta.env.DEV` guarantees this is stripped
 * from production builds (Vite replaces it with false).
 */
export function isMockMode(): boolean {
  if (!import.meta.env.DEV) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('mock') === '1' || window.location.hash.includes('mock');
}
