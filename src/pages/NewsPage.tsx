/**
 * Financial news headline list (TrailBase Records API, `news` table).
 *
 * Pagination is cursor-based: each response carries the cursor for the
 * NEXT page. The server has no page numbers and no backward cursor, so
 * we keep a stack of cursors — cursors[i] is the cursor that fetches
 * page i (cursors[0] = '' for the first page). That makes
 * Previous / Next / First all work.
 *
 * Order: server default is newest-first (id DESC); we rely on it.
 *
 * Note: the list response exposes no total row count, so the pager
 * shows "Page N" without "of M".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { countNews, getTodayTickers, listNews } from '../api/news';
import { useAuth } from '../hooks/useAuth';
import { AuthError, type AuthTokens } from '../types/auth';
import type { NewsRecord } from '../types/news';
import { isMockMode } from '../utils/devMock';
import { translateList } from '../utils/translate';
import { SentimentIcon } from '../components/SentimentIcon';
import { StatsPage } from './StatsPage';

const PAGE_SIZES = [10, 20, 50, 100] as const;

/**
 * Today's date as YYYY-MM-DD in the user's LOCAL timezone.
 * `toISOString()` gives UTC, which is wrong for users east/west of UTC
 * near midnight — e.g. 11 PM Pacific is already "tomorrow" in UTC.
 */
function getLocalToday(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Uppercase ticker label; null when a record has no usable ticker. */
function getTickerLabel(tick: NewsRecord['tick']): string | null {
  const label = tick?.trim();
  if (!label || label.toUpperCase() === 'NULL') return null;
  return label.toUpperCase();
}

const MOCK_RECORDS: NewsRecord[] = [
  { id: 2921, idns: 'b63903072', pubs: 'benzinga', pubt: '2026-12-06 21:00:33', news: 'Elon Musk Just Put a One-Week Clock on His SpaceX Giveaway: Be Sure to Claim Your Childs Account', baro: 1, tick: 'TSLA' },
  { id: 2920, idns: 'b63903093', pubs: 'benzinga', pubt: '2026-12-06 21:00:33', news: 'Vindication’: Elon Musk Reacts as Todd Blanche Finds No Evidence’ Nvidia Broke Criminal Law', baro: -1, tick: 'NVDA' },
  { id: 2919, idns: 'b63903143', pubs: 'benzinga', pubt: '2026-12-06 21:00:33', news: 'Is Your Debit Card Safe From Fraud? Thieves Charged $30K to Dave Ramseys Wifes Card', baro: -1, tick: 'DAVE' },
  { id: 2918, idns: 'b63903194', pubs: 'benzinga', pubt: '2026-12-06 21:06:33', news: 'Trumps Arch Could Be Paid for With TikTok Settlement Money and DOJ Says Its a Public Gift', baro: 0, tick: null },
  { id: 2917, idns: 'b63903211', pubs: 'benzinga', pubt: '2026-12-06 20:58:12', news: 'Fed Minutes Signal Patience on Rate Cuts as Inflation Cools Toward 2.4 Percent', baro: 1, tick: null },
  { id: 2916, idns: 'b63903245', pubs: 'benzinga', pubt: '2026-12-06 20:51:47', news: 'Oil Slips Below 68 Dollars on Surprising Inventory Build, Trimmers Watch Closely', baro: 0, tick: 'XOM' },
];

export function NewsPage() {
  const { user, logout, refreshSession, tokens } = useAuth();

  const [pageSize, setPageSize] = useState<number>(20);
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<NewsRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);
  /** total row count for the pager ("of M"); fetched once per login */
  const [total, setTotal] = useState<number | null>(null);

  /** Top-bar segmented filter: Today (default on login) / All / Stats */
  const [filter, setFilter] = useState<'today' | 'all' | 'stats'>('today');
  /** Ticker toggle: when pressed, show only rows that have a stock ticker. */
  const [tickerOnly, setTickerOnly] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  /** Today's tickers with counts (shown above the headline list when filter=today) */
  const [todayTickers, setTodayTickers] = useState<{ ticker: string; count: number }[]>([]);

  /** Simplified-Chinese translation toggle for the headlines */
  const [zh, setZh] = useState(false);
  const [zhTexts, setZhTexts] = useState<string[] | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  /** guards against out-of-order translation results */
  const translateReqRef = useRef(0);
  /** debounce: iOS WebKit can report one physical tap as two clicks;
      a second toggle within 400ms would flip zh back and abort the
      perceived "flash then nothing" behavior */
  const lastToggleRef = useRef(0);

  function toggleZh() {
    const now = Date.now();
    if (now - lastToggleRef.current < 400) return;
    lastToggleRef.current = now;
    setZh((v) => !v);
  }

  // Leaving the Stats view resets the translate toggle to unpressed —
  // Stats has no headlines, so a pressed state carried over from there
  // would be meaningless on the news list.
  useEffect(() => {
    if (filter !== 'stats') {
      setZh(false);
      setZhTexts(null);
      setTranslating(false);
      setTranslateError(null);
    }
  }, [filter]);

  /** cursors[i] = cursor used to fetch page i; '' for the first page */
  const cursorsRef = useRef<string[]>(['']);
  /** token mirror so the fetch callback never sees a stale closure */
  const tokensRef = useRef<AuthTokens | null>(tokens);
  tokensRef.current = tokens;
  const loadRef = useRef<(pageIndex: number, size: number, since?: string) => void>(() => {});

  const load = useCallback(
    async (pageIndex: number, size: number, since?: string) => {
      const active = tokensRef.current;
      if (!active) return;
      setLoading(true);
      setError(null);

      const cursor = cursorsRef.current[pageIndex] ?? '';
      const fetchOnce = (t: AuthTokens) => listNews({ limit: size, cursor, since }, t.authToken);

      try {
        let data;
        try {
          data = await fetchOnce(active);
        } catch (err) {
          // JWT expired (short-lived by design): refresh once and retry
          if (err instanceof AuthError && err.status === 401) {
            const fresh = await refreshSession();
            data = await fetchOnce(fresh);
          } else {
            throw err;
          }
        }
        cursorsRef.current = [
          ...cursorsRef.current.slice(0, pageIndex + 1),
          data.cursor ?? '',
        ];
        setItems(data.records);
        setHasNext(data.records.length >= size && Boolean(data.cursor));
        setPage(pageIndex);
      } catch (err) {
        setError(err instanceof AuthError ? err.message : 'Something went wrong. Please try again.');
        setItems([]);
      } finally {
        setLoading(false);
      }
    },
    [refreshSession],
  );
  loadRef.current = load;

  // Load the first page on mount, when page size changes, or when filter changes.
  // loadRef avoids re-running this effect when the token refreshes.
  useEffect(() => {
    if (isMockMode()) {
      setItems(MOCK_RECORDS);
      setHasNext(false);
      setLoading(false);
      setTotal(2866);
      return;
    }
    cursorsRef.current = [''];
    // "Today" filter: only show news published today (local date)
    const since = filter === 'today' ? getLocalToday() : undefined;
    loadRef.current(0, pageSize, since);

    // Fetch today's tickers when filter is "today"
    if (filter === 'today' && since) {
      const active = tokensRef.current;
      if (active) {
        getTodayTickers(active.authToken, since)
          .then(setTodayTickers)
          .catch(() => setTodayTickers([]));
      }
    } else {
      setTodayTickers([]);
    }
  }, [pageSize, filter]);

  // Total count: fetched on mount and when filter changes (Today vs All
  // show different totals). Purely cosmetic — failures leave the pager
  // without the "of M" suffix.
  const fetchCount = useCallback(
    async (since?: string) => {
      const active = tokensRef.current;
      if (!active) return;
      try {
        let n: number;
        try {
          n = await countNews(active.authToken, since);
        } catch (err) {
          if (err instanceof AuthError && err.status === 401) {
            const fresh = await refreshSession();
            n = await countNews(fresh.authToken, since);
          } else {
            throw err;
          }
        }
        setTotal(n);
      } catch {
        // keep total null; pager degrades gracefully
      }
    },
    [refreshSession],
  );

  useEffect(() => {
    const since = filter === 'today' ? getLocalToday() : undefined;
    void fetchCount(since);
  }, [fetchCount, filter]);

  // Keep headlines translated while the toggle is on; re-run on page
  // changes (cached originals resolve instantly). Translation only
  // applies to the news list — the Stats page has no headlines, so the
  // effect is inert there.
  useEffect(() => {
    if (!zh || filter === 'stats') {
      setZhTexts(null);
      setTranslateError(null);
      return;
    }
    if (!items || items.length === 0) {
      setZhTexts([]);
      return;
    }
    const reqId = ++translateReqRef.current;
    // Hard timeout: a hanging request must never freeze the busy state
    // (which would leave the toggle button stuck disabled).
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);

    setZhTexts(null);
    setTranslating(true);
    setTranslateError(null);
    translateList(items.map((item) => item.news), controller.signal)
      .then((res) => {
        if (translateReqRef.current === reqId) setZhTexts(res);
      })
      .catch((err: unknown) => {
        if (translateReqRef.current !== reqId) return;
        if ((err as Error)?.name === 'AbortError') {
          // cleanup aborts (toggle off / StrictMode) are silent;
          // a timeout abort surfaces as an error
          if (timedOut) {
            setTranslateError('Translation timed out. Please try again.');
            setZh(false);
          }
          return;
        }
        // Surface the real reason (network/CORS/parse) in the banner so
        // device-specific failures are diagnosable from the UI alone.
        console.error('[translate] failed:', err);
        setTranslateError(
          `Translation failed: ${(err as Error)?.message ?? 'unknown error'}. Please try again.`,
        );
        setZh(false);
      })
      .finally(() => {
        if (translateReqRef.current === reqId) setTranslating(false);
      });

    // NOTE: cleanup deliberately does NOT abort the in-flight fetch —
    // aborting on toggle-off killed translations when iOS double-fired
    // the tap. The reqId guard ignores stale results and the 8s timeout
    // still caps a hanging request; completed results stay cached.
    return () => clearTimeout(timer);
  }, [zh, items, filter]);

  const totalPages = total !== null ? Math.max(1, Math.ceil(total / pageSize)) : 0;

  // Today's date for filtering (YYYY-MM-DD in LOCAL timezone, not UTC)
  const todayStr = getLocalToday();
  const sinceFilter = filter === 'today' ? todayStr : undefined;

  // The Ticker toggle filters the already-loaded page without refetching.
  // Keep each row's original index so zhTexts stays aligned with the item.
  const visibleEntries = items
    ?.map((item, index) => ({ item, index }))
    .filter(({ item }) => !tickerOnly || getTickerLabel(item.tick) !== null);

  function goFirst() {
    cursorsRef.current = [''];
    void load(0, pageSize, sinceFilter);
  }
  function goPrev() {
    if (page > 0) void load(page - 1, pageSize, sinceFilter);
  }
  function goNext() {
    if (hasNext) void load(page + 1, pageSize, sinceFilter);
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden px-3 py-4 sm:px-6 sm:py-6">
      {/* Outer panel: one raised surface holding the top bar and the
          content frame (reference: themesberg neumorphism-ui panel).
          Generous inner padding so nothing hugs the edges. */}
      <div className="neu-panel mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col p-4 sm:p-6">
        {/* Top bar. Tablets/desktop: three columns — brand left, filter group
            dead-center, account right; the grid keeps the buttons on the
            true horizontal middle. Narrow screens: brand + account share the
            first line, and the filters get the full second line so all four
            buttons + search fit without shrinking or overlapping. */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4 max-md:grid-cols-2 max-md:gap-y-2">
          <h1 className="font-display justify-self-start whitespace-nowrap text-lg uppercase tracking-wide text-[#374151] sm:text-2xl lg:text-3xl max-md:order-1">
            JK Popcorn
          </h1>

        {/* Filter buttons: Ticker toggle / Today / All / Stats + search icon —
            one horizontal line, centered in the middle column. */}
        <div
          className="flex shrink-0 items-center justify-center gap-1.5 sm:gap-3 lg:gap-5 max-md:order-3 max-md:col-span-2"
          role="tablist"
          aria-label="Headline filters"
        >
          <button
            type="button"
            aria-pressed={tickerOnly}
            title={tickerOnly ? 'Show all headlines' : 'Show only headlines with a ticker'}
            data-active={tickerOnly}
            className="neu-segbtn"
            onClick={() => setTickerOnly((v) => !v)}
          >
            Ticker
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'today'}
            data-active={filter === 'today'}
            className="neu-segbtn"
            onClick={() => setFilter('today')}
          >
            Today
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            data-active={filter === 'all'}
            className="neu-segbtn"
            onClick={() => setFilter('all')}
          >
            All
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'stats'}
            data-active={filter === 'stats'}
            className="neu-segbtn"
            onClick={() => setFilter('stats')}
          >
            Stats
          </button>
          <button
            type="button"
            aria-label="Search headlines"
            title="Search"
            aria-pressed={searchOpen}
            data-active={searchOpen}
            className="neu-segbtn neu-segbtn--icon"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <svg
              viewBox="0 0 24 24"
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
          </button>
        </div>

        <div className="flex min-w-0 shrink items-center justify-end gap-2 max-md:order-2 max-sm:gap-1">
          {user && (
            <span className="hidden max-w-40 truncate text-xs text-[var(--neu-label)] lg:inline">
              {user.account}
            </span>
          )}
          <button
            type="button"
            onClick={toggleZh}
            aria-pressed={zh}
            aria-label={zh ? 'Show original English headlines' : 'Translate headlines to Simplified Chinese'}
            title={zh ? 'Show original English' : 'Translate to Simplified Chinese'}
            className="neu-round-btn"
          >
            {translating ? (
              <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
                <path d="M12.87 15.07l-2.54-2.51.03-.03c1.74-1.94 2.98-4.17 3.71-6.53H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            aria-label="Sign out"
            title="Sign out"
            className="neu-round-btn"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
              <path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Content frame: the news list and the stats view share this slot.
          Both stay mounted — switching to Stats just hides the list with
          `hidden` (no unmount, no refetch, scroll/pagination preserved)
          and renders the stats overlay on top. Width comes from the panel. */}
      <div className="relative mt-4 flex min-h-0 flex-1 flex-col">
        {/* News section (kept mounted; hidden while Stats is shown) */}
        <div className={filter === 'stats' ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
          {/* Headline list: full width up to the cap; scrolls internally.
              pt/pb reserve room for the vertical glow shadows; no horizontal
              padding needed (shadows have no x-spread), so squares span the
              full column width and align with the top bar and pager edges */}
          <div className="neu-scroll min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain pt-3 pb-2">
          {/* Today's Tickers: compact 2-line layout showing stock symbols
              mentioned in today's news, sorted by mention count.
              flex-wrap ensures no overflow on narrow screens (iPad). */}
          {filter === 'today' && todayTickers.length > 0 && (
            <div className="neu-alert mb-3 py-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs">
                {todayTickers.map((t) => (
                  <span key={t.ticker} className="whitespace-nowrap">
                    <span className="font-medium text-blue-600">{t.ticker}</span>
                    <span className="text-[var(--neu-label)]">:{t.count}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {translateError && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
            >
              {translateError}
            </div>
          )}

          {loading && (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--neu-label)]">
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
              Loading headlines…
            </div>
          )}

          {!loading && !error && visibleEntries?.length === 0 && (
            <p className="py-10 text-center text-sm text-[var(--neu-label)]">
              {tickerOnly && items && items.length > 0
                ? 'No headlines with a ticker on this page.'
                : 'No headlines yet.'}
            </p>
          )}

          {!loading &&
            visibleEntries?.map(({ item, index }, visibleIndex) => {
              // First & last row of the page mark the page's time range:
              // newest (top) and oldest (bottom) publish times.
              const showTime = visibleIndex === 0 || visibleIndex === visibleEntries.length - 1;
              const ticker = getTickerLabel(item.tick);
              return (
                <article key={item.id} className="neu-item flex items-center gap-3">
                  <p className="min-w-0 flex-1">
                    {zh && zhTexts ? (zhTexts[index] ?? item.news) : item.news}
                    {showTime && (
                      <span className="ml-2 whitespace-nowrap text-xs text-indigo-600">
                        {item.pubt}
                      </span>
                    )}
                  </p>
                  {/* Right-hand columns have fixed widths so ticker badges
                      (and sentiment icons) line up on every row, including
                      rows where either one is absent. */}
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="neu-ticker-slot">
                      {ticker && <span className="neu-ticker">{ticker}</span>}
                    </span>
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                      <SentimentIcon baro={item.baro} />
                    </span>
                  </div>
                </article>
              );
            })}
        </div>

        {/* Pager: one row — icon controls left, page-size select right */}
        <div className="mt-3 flex w-full flex-nowrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="neu-icon-btn"
              disabled={page === 0 || loading}
              onClick={goFirst}
              aria-label="First page"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11 17l-5-5 5-5" />
                <path d="M18 17l-5-5 5-5" />
              </svg>
            </button>
            <button
              type="button"
              className="neu-icon-btn"
              disabled={page === 0 || loading}
              onClick={goPrev}
              aria-label="Previous page"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
            <span className="whitespace-nowrap text-center text-xs tabular-nums text-[var(--neu-label)]">
              Page {page + 1}
              {total !== null && totalPages > 0 && ` of ${totalPages}`}
            </span>
            <button
              type="button"
              className="neu-icon-btn"
              disabled={!hasNext || loading}
              onClick={goNext}
              aria-label="Next page"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
            {/* Total sits right of the Next icon */}
            {total !== null && (
              <span className="whitespace-nowrap text-center text-xs tabular-nums text-[var(--neu-label)]">
                Total: {total}
              </span>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--neu-label)]">
            <span className="hidden sm:inline">Per page</span>
            <span className="relative inline-flex">
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="neu-select"
                aria-label="Headlines per page"
              >
                {PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <svg
                className="pointer-events-none absolute right-3 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--neu-label)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </span>
          </label>
        </div>
        </div>
        {/* /news section */}

        {/* Stats overlay: rendered on top of the (hidden) news list when
            the Stats tab is active. Kept mounted-free — it only exists
            while visible, but the news data below is never discarded. */}
        {filter === 'stats' && <StatsPage />}
      </div>
      {/* /content frame */}
      </div>
      {/* /outer panel */}

      {/* Logout confirmation dialog */}
      {confirmLogout && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm sign out"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmLogout(false);
          }}
          onKeyDown={(e) => {
            // Enter key should NOT trigger logout — only Escape or clicking Cancel
            if (e.key === 'Escape') {
              setConfirmLogout(false);
            }
          }}
        >
          <div className="neu-panel w-full max-w-xs p-6 text-center">
            <p className="text-base font-semibold text-[#1e293b]">Sign out?</p>
            <p className="mt-2 text-sm text-[var(--neu-label)]">
              You will need to sign in again to view headlines.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmLogout(false)}
                className="neu-pill-btn flex-1"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmLogout(false);
                  logout();
                }}
                className="neu-pill-btn neu-pill-btn--danger flex-1"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
