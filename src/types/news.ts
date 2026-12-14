/**
 * TrailBase `news` records (see news_read_schema.json).
 * Only `id`, `idns`, `pubs`, `pubt`, `news` are guaranteed by the schema;
 * the rest are nullable extras.
 */
export interface NewsRecord {
  /** integer primary key, insertion order */
  id: number;
  idns: string;
  /** publisher name, e.g. "benzinga" */
  pubs: string;
  /** publish time, "YYYY-MM-DD HH:MM:SS" (lexicographic = chronological) */
  pubt: string;
  /** headline text — the only column displayed for now */
  news: string;
  link?: string | null;
  /** sentiment: 1 = positive, 0 = neutral, -1 = negative, null = unlabeled */
  baro?: number | null;
  /** stock ticker mentioned in the headline (may be null/absent) */
  tick?: string | null;
  keyw?: string | null;
  ners?: string | null;
}

/**
 * GET /api/records/v1/news response.
 * Pagination is cursor-based: `cursor` is the argument for the NEXT page
 * request (empty/null when there is nothing more).
 */
export interface NewsPageResponse {
  cursor: string | null;
  records: NewsRecord[];
}

/** Response of GET /api/records/v1/news?count=true&limit=0 (verified live) */
export interface NewsCountResponse {
  total_count: number;
  records: NewsRecord[];
}
