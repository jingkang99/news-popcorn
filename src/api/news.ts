/**
 * TrailBase Records API — news table.
 *
 * Contract (verified against the live server, 2026-12-06):
 *  - GET /api/records/v1/news?limit=<n>[&cursor=<c>]  (Bearer auth token)
 *  - 200 → { cursor: string | null, records: NewsRecord[] }
 *  - default order is newest-first (id DESC); `sort=-pubt` also accepted
 *  - pagination is cursor-based: pass the `cursor` from the previous
 *    response to get the following page
 */
import { apiFetch } from './client';
import type { NewsPageResponse } from '../types/news';

export interface ListNewsParams {
  limit: number;
  /** cursor of the page to fetch; omit/empty for the first page */
  cursor?: string;
}

export async function listNews(
  params: ListNewsParams,
  token: string | null,
): Promise<NewsPageResponse> {
  const qs = new URLSearchParams({ limit: String(params.limit) });
  if (params.cursor) qs.set('cursor', params.cursor);
  return apiFetch<NewsPageResponse>(`/api/records/v1/news?${qs.toString()}`, { token });
}
