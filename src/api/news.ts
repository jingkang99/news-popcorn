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
import type { NewsCountResponse, NewsPageResponse } from '../types/news';

export interface ListNewsParams {
  limit: number;
  /** cursor of the page to fetch; omit/empty for the first page */
  cursor?: string;
  /** filter to records published on or after this date (YYYY-MM-DD) */
  since?: string;
}

export async function listNews(
  params: ListNewsParams,
  token: string | null,
): Promise<NewsPageResponse> {
  const qs = new URLSearchParams({ limit: String(params.limit) });
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.since) {
    // TrailBase filter: filter[pubt][$gte]=<date>
    qs.set('filter%5Bpubt%5D%5B%24gte%5D', params.since);
  }
  return apiFetch<NewsPageResponse>(`/api/records/v1/news?${qs.toString()}`, { token });
}

/**
 * Total row count. The list endpoint exposes no total (cursor pagination),
 * but `?count=true&limit=0` returns { total_count } — verified live 2026-12.
 * Optionally filter by publish date (same syntax as listNews).
 */
export async function countNews(token: string | null, since?: string): Promise<number> {
  let url = '/api/records/v1/news?count=true&limit=0';
  if (since) {
    url += `&filter%5Bpubt%5D%5B%24gte%5D=${encodeURIComponent(since)}`;
  }
  const data = await apiFetch<NewsCountResponse>(url, { token });
  return data.total_count;
}

/** Sentiment distribution of the `baro` column. */
export interface SentimentStats {
  /** all rows, including unlabeled */
  total: number;
  /** rows with baro = 1 (positive) */
  positive: number;
  /** rows with baro = 0 (neutral) */
  neutral: number;
  /** rows with baro = -1 (negative) */
  negative: number;
  /** rows with baro IS NULL (not yet labeled) */
  unlabeled: number;
  /** labeled rows only (positive + neutral + negative) */
  labeled: number;
}

/**
 * Sentiment distribution, equivalent to:
 *   SELECT baro, count(1) FROM newsdepot WHERE baro IS NOT NULL GROUP BY baro
 *
 * The Record API has no GROUP BY, so this runs four `count=true&limit=0`
 * requests (counts only — no record data crosses the wire) and aggregates
 * client-side. All four run in parallel.
 */
export async function getSentimentStats(token: string | null): Promise<SentimentStats> {
  // TrailBase filter syntax: filter[<column>][<op>]=<value>. The brackets
  // and the `$` must be percent-encoded, but the `=` between the filter
  // and its value stays literal — encoding it produces a 400.
  const countFilter = (op: string, value: string) =>
    apiFetch<NewsCountResponse>(
      `/api/records/v1/news?count=true&limit=0&filter%5Bbaro%5D%5B${encodeURIComponent(
        op,
      )}%5D=${encodeURIComponent(value)}`,
      { token },
    );

  const [totalRes, posRes, neuRes, negRes, nullRes] = await Promise.all([
    apiFetch<NewsCountResponse>('/api/records/v1/news?count=true&limit=0', { token }),
    countFilter('$eq', '1'),
    countFilter('$eq', '0'),
    countFilter('$eq', '-1'),
    countFilter('$is', 'NULL'),
  ]);

  const total = totalRes.total_count;
  const positive = posRes.total_count;
  const neutral = neuRes.total_count;
  const negative = negRes.total_count;
  const unlabeled = nullRes.total_count;

  return {
    total,
    positive,
    neutral,
    negative,
    unlabeled,
    labeled: positive + neutral + negative,
  };
}
