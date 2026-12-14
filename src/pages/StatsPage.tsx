/**
 * StatsPage — analytics view for news headlines.
 *
 * Shown when the user clicks the "Stats" button in the top bar. The top
 * bar (brand, filter buttons, translate/sign-out) stays put; NewsPage
 * hides the news list and renders this on top.
 *
 * The Overview section loads real sentiment distribution from TrailBase
 * on mount (four parallel count queries — see api/news.getSentimentStats).
 * Time-range buttons (1M / 6M / All) re-query with a pubt date filter.
 * The Stock News Count grid still uses demo data.
 */
import { useCallback, useEffect, useState } from 'react';
import { getSentimentStats, type SentimentStats } from '../api/news';
import { useAuth } from '../hooks/useAuth';
import { AuthError } from '../types/auth';

type TimeRange = '1M' | '6M' | 'All';

/** Compute the "since" date (YYYY-MM-DD, local) for a time range. */
function rangeSince(range: TimeRange): string | undefined {
  if (range === 'All') return undefined;
  const d = new Date();
  if (range === '1M') {
    d.setMonth(d.getMonth() - 1);
  } else {
    d.setMonth(d.getMonth() - 6);
  }
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface StatCard {
  label: string;
  /** headline number shown on every card */
  value: string;
  /** percentage shown on the three sentiment cards */
  percent?: number;
  /** ring color for the sentiment cards */
  color?: string;
}

/** Build the Overview cards from live sentiment counts. */
function buildCards(stats: SentimentStats): StatCard[] {
  const pct = (n: number) => (stats.labeled > 0 ? Math.round((n / stats.labeled) * 100) : 0);
  return [
    { label: 'Total Headlines', value: stats.total.toLocaleString('en-US') },
    {
      label: 'Positive',
      value: stats.positive.toLocaleString('en-US'),
      percent: pct(stats.positive),
      color: '#22c55e',
    },
    {
      label: 'Neutral',
      value: stats.neutral.toLocaleString('en-US'),
      percent: pct(stats.neutral),
      color: '#94a3b8',
    },
    {
      label: 'Negative',
      value: stats.negative.toLocaleString('en-US'),
      percent: pct(stats.negative),
      color: '#ef4444',
    },
  ];
}

/** Demo data for the stock symbol news stats grid */
interface StockRow {
  count: number;
  symbol: string;
}

const STOCK_DATA: StockRow[] = [
  { count: 562, symbol: 'NVD' },
  { count: 147, symbol: 'TSL' },
  { count: 85, symbol: 'MU' },
  { count: 69, symbol: 'BRK' },
  { count: 51, symbol: 'AMZ' },
  { count: 50, symbol: 'AVG' },
  { count: 35, symbol: 'ORC' },
  { count: 35, symbol: 'COS' },
  { count: 35, symbol: 'AAP' },
  { count: 30, symbol: 'GOO' },
  { count: 30, symbol: 'GME' },
  { count: 26, symbol: 'MST' },
  { count: 26, symbol: 'MSF' },
  { count: 26, symbol: 'MRV' },
  { count: 25, symbol: 'MET' },
  { count: 24, symbol: 'COI' },
  { count: 24, symbol: 'AMD' },
  { count: 23, symbol: 'LUL' },
  { count: 22, symbol: 'CRW' },
  { count: 21, symbol: 'IBM' },
  { count: 21, symbol: 'ADB' },
  { count: 20, symbol: 'SND' },
  { count: 20, symbol: 'RH' },
  { count: 20, symbol: 'F' },
  { count: 18, symbol: 'BE' },
  { count: 17, symbol: 'PLT' },
  { count: 17, symbol: 'CRM' },
  { count: 16, symbol: 'TOL' },
  { count: 16, symbol: 'CRW' },
  { count: 16, symbol: 'CIE' },
  { count: 15, symbol: 'IRE' },
  { count: 14, symbol: 'NBI' },
  { count: 14, symbol: 'JPM' },
  { count: 13, symbol: 'M' },
  { count: 12, symbol: 'SNO' },
  { count: 12, symbol: 'RIV' },
  { count: 12, symbol: 'PL' },
  { count: 12, symbol: 'NET' },
  { count: 12, symbol: 'HOO' },
  { count: 12, symbol: 'DJT' },
  { count: 12, symbol: 'CHW' },
  { count: 11, symbol: 'PAN' },
  { count: 11, symbol: 'INT' },
  { count: 11, symbol: 'DOC' },
  { count: 11, symbol: 'DEL' },
  { count: 11, symbol: 'BLK' },
  { count: 11, symbol: 'ABN' },
  { count: 10, symbol: 'ULT' },
  { count: 10, symbol: 'UBE' },
  { count: 10, symbol: 'T' },
  { count: 10, symbol: 'SPO' },
  { count: 10, symbol: 'DIS' },
  { count: 9, symbol: 'TSM' },
  { count: 9, symbol: 'STL' },
  { count: 9, symbol: 'LLY' },
  { count: 9, symbol: 'CBR' },
  { count: 9, symbol: 'BIR' },
  { count: 9, symbol: 'BB' },
  { count: 9, symbol: 'ARM' },
  { count: 8, symbol: 'SNP' },
  { count: 8, symbol: 'SMC' },
  { count: 8, symbol: 'SAI' },
  { count: 8, symbol: 'MDB' },
  { count: 8, symbol: 'DG' },
  { count: 8, symbol: 'CPB' },
  { count: 8, symbol: 'APP' },
  { count: 8, symbol: 'ACN' },
  { count: 7, symbol: 'XOM' },
  { count: 7, symbol: 'TTE' },
  { count: 7, symbol: 'RBR' },
  { count: 7, symbol: 'OKT' },
  { count: 7, symbol: 'NIO' },
  { count: 7, symbol: 'KR' },
  { count: 7, symbol: 'JNJ' },
  { count: 7, symbol: 'GS' },
  { count: 7, symbol: 'FDX' },
  { count: 7, symbol: 'CIF' },
  { count: 7, symbol: 'AZO' },
  { count: 6, symbol: 'VSC' },
  { count: 6, symbol: 'THO' },
  { count: 6, symbol: 'TGT' },
  { count: 6, symbol: 'RBL' },
  { count: 6, symbol: 'PAT' },
  { count: 6, symbol: 'NOW' },
  { count: 6, symbol: 'GLX' },
  { count: 6, symbol: 'GIS' },
  { count: 6, symbol: 'CRD' },
  { count: 6, symbol: 'BTC' },
  { count: 6, symbol: 'BMY' },
  { count: 6, symbol: 'BAC' },
  { count: 6, symbol: 'AVA' },
  { count: 6, symbol: 'AST' },
  { count: 6, symbol: 'AMA' },
  { count: 5, symbol: 'WMT' },
  { count: 5, symbol: 'VEE' },
  { count: 5, symbol: 'UNF' },
  { count: 5, symbol: 'SFI' },
  { count: 5, symbol: 'S' },
  { count: 5, symbol: 'RKL' },
  { count: 5, symbol: 'OLL' },
];

/**
 * Donut/ring chart with the percentage rendered inside the ring —
 * matches the reference icon (colored arc over a light track, value
 * centered). Uses SVG stroke-dasharray for the proportional arc.
 */
function RingIcon({ percent, color }: { percent: number; color: string }) {
  const r = 15.9155; // circumference = 100 (2πr), so dasharray maps to %
  const circ = 2 * Math.PI * r;
  const dash = (percent / 100) * circ;

  return (
    <svg viewBox="0 0 40 40" className="h-8 w-8 shrink-0" aria-hidden="true">
      {/* light track */}
      <circle cx="20" cy="20" r={r} fill="none" stroke="rgba(166,180,200,0.3)" strokeWidth="4" />
      {/* colored progress arc, starting at 12 o'clock */}
      <circle
        cx="20"
        cy="20"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${circ - dash}`}
        transform="rotate(-90 20 20)"
      />
      {/* percentage centered inside the ring */}
      <text
        x="20"
        y="20"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="12"
        fontWeight="700"
        fill="#1e293b"
      >
        {percent}
      </text>
    </svg>
  );
}

export function StatsPage() {
  const { tokens, refreshSession } = useAuth();
  const [stats, setStats] = useState<SentimentStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<TimeRange>('1M');

  // Load sentiment stats for the selected time range. Re-runs when the
  // range changes; the effect body is stable via useCallback on tokens.
  const loadStats = useCallback(
    async (since?: string) => {
      const active = tokens;
      if (!active) return;
      setLoading(true);
      setError(null);
      try {
        let data;
        try {
          data = await getSentimentStats(active.authToken, since);
        } catch (err) {
          // JWT expired: refresh once and retry
          if (err instanceof AuthError && err.status === 401) {
            const fresh = await refreshSession();
            data = await getSentimentStats(fresh.authToken, since);
          } else {
            throw err;
          }
        }
        setStats(data);
      } catch (err) {
        setError(
          err instanceof AuthError ? err.message : 'Failed to load analytics. Please try again.',
        );
      } finally {
        setLoading(false);
      }
    },
    [tokens, refreshSession],
  );

  // Initial load + re-load on range change
  useEffect(() => {
    void loadStats(rangeSince(range));
  }, [range, loadStats]);

  const cards = stats ? buildCards(stats) : null;

  return (
    <div className="neu-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pt-3 pb-2">
      <h2 className="mb-3 text-lg font-semibold text-[#1e293b]">Analytics Overview</h2>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {loading && !cards ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="neu-stat-card animate-pulse">
              <div className="h-3 w-20 rounded bg-[rgba(166,180,200,0.35)]" />
              <div className="mt-2 h-6 w-16 rounded bg-[rgba(166,180,200,0.35)]" />
            </div>
          ))}
        </div>
      ) : (
        cards && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {cards.map((s) => (
              <div key={s.label} className="neu-stat-card">
                <p className="text-xs font-medium tracking-wide text-[var(--neu-label)]">
                  {s.label}
                </p>

                {/* Every card leads with its number, tight under the label.
                    Sentiment cards put the ring on the SAME row, right of the
                    number, so the icons line up horizontally across cards.
                    The ring carries the percentage inside it — no separate
                    text label. */}
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="text-2xl font-bold leading-none text-[#1e293b]">{s.value}</p>
                  {s.percent !== undefined && (
                    <RingIcon percent={s.percent} color={s.color ?? '#94a3b8'} />
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {/* Stock news count: column-major layout — items 1-20 fill the first
          column top-to-bottom, 21-40 the second, and so on. CSS grid with
          grid-flow-col + a fixed row count produces exactly this ordering. */}
      <div className="mb-3 mt-6 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-[#1e293b]">Stock News Count</h2>
        <div className="flex gap-1.5" role="group" aria-label="Time range">
          {(['1M', '6M', 'All'] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              data-active={range === r}
              onClick={() => setRange(r)}
              className="neu-segbtn neu-segbtn--sm"
            >
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className="neu-table-card p-4">
        <div
          className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3 md:grid-cols-5"
          style={{ gridAutoFlow: 'column', gridTemplateRows: 'repeat(20, auto)' }}
        >
          {STOCK_DATA.map((row, i) => (
            <div key={`${row.symbol}-${i}`} className="flex items-baseline gap-2 py-0.5">
              <span className="w-10 shrink-0 text-right text-sm font-semibold tabular-nums text-[#374151]">
                {row.count}
              </span>
              <span className="text-sm font-medium text-[#1e293b]">{row.symbol}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
