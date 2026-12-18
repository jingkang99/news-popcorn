/**
 * analyze_news.mjs — Optimized LLM batch processor for financial news sentiment & ticker extraction.
 *
 * Reads `_newsdumpt.csv` (or a specified CSV) with `idns,news` columns and produces:
 *   1. Space-separated results file: `<newsid> <sentiment> <ticker|NULL>`
 *      e.g. `b64277119 0 SCHW`
 *   2. SQL update file:
 *      `UPDATE newsdepot SET baro = '0', tick = 'SCHW' WHERE idns = 'b64277119';`
 *      `UPDATE newsdepot SET baro = '0', tick = NULL WHERE idns = '235302258';`
 *
 * Usage:
 *   node --env-file=env analyze_news.mjs [options]
 *   GEMINI_API_KEY=... node analyze_news.mjs --gemini --input "_newsdumpt (2).csv"
 *
 * Options:
 *   --input <path>        Input CSV file (default: _newsdumpt.csv)
 *   --out-txt <path>      Output space-separated file (default: _news_sentiment.txt)
 *   --out-sql <path>      Output SQL update file (default: _news_updates.sql)
 *   --gemini              Use Google Gemini API (requires GEMINI_API_KEY or GOOGLE_API_KEY)
 *   --local               Force local OpenAI-compatible LLAMA_API_URL
 *   --model <name>        Model name (Gemini default: gemini-2.5-flash)
 *   --batch-size <n>      Headlines per LLM batch (default: 20)
 *   --concurrency <n>     Concurrent LLM requests (default: 3)
 *   --limit <n>           Process only first N data rows (useful for testing)
 *   --think               Enable LLM reasoning mode on primary pass (slower)
 *   --no-verify           Skip targeted reasoning re-check on ambiguous rows
 *   --fresh               Ignore cached progress JSONL and reprocess all rows
 *   -h, --help            Show this help
 */

import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';

/* ------------------------------------------------------------------ */
/* Configuration & CLI arguments                                      */
/* ------------------------------------------------------------------ */

const DEFAULT_INPUT = '_newsdumpt.csv';
const DEFAULT_OUT_TXT = '_news_sentiment.txt';
const DEFAULT_OUT_SQL = '_news_updates.sql';
const PROMPT_VERSION = 'v1';

// Unicode Unit Separator (U+241F) and bracketed index markers avoid collision
// with commas, pipes, quotes, colons, or dashes inside news headlines.
const SEP = '\u241F';

function parseArgs(argv) {
  const opts = {
    input: DEFAULT_INPUT,
    outTxt: DEFAULT_OUT_TXT,
    outSql: DEFAULT_OUT_SQL,
    provider: null,
    model: '',
    batchSize: Number(process.env.BATCH_SIZE ?? 20),
    concurrency: Number(process.env.CONCURRENCY ?? 3),
    limit: Infinity,
    think: false,
    verify: true,
    fresh: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (a === '--out-txt' && argv[i + 1]) opts.outTxt = argv[++i];
    else if (a === '--out-sql' && argv[i + 1]) opts.outSql = argv[++i];
    else if (a === '--gemini') opts.provider = 'gemini';
    else if (a === '--local') opts.provider = 'local';
    else if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if (a === '--batch-size' && argv[i + 1]) opts.batchSize = Math.max(1, Number(argv[++i]));
    else if (a === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]));
    else if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Number(argv[++i]));
    else if (a === '--think') opts.think = true;
    else if (a === '--no-verify') opts.verify = false;
    else if (a === '--fresh') opts.fresh = true;
    else if (!a.startsWith('-')) opts.input = a;
    else {
      console.error(`[error] unknown argument: ${a}`);
      process.exit(1);
    }
  }
  return opts;
}

const OPTS = parseArgs(process.argv.slice(2));

if (OPTS.help) {
  console.log(`Usage: node --env-file=env analyze_news.mjs [options]

Options:
  --input <path>        Input CSV file (default: ${DEFAULT_INPUT})
  --out-txt <path>      Output space-separated file (default: ${DEFAULT_OUT_TXT})
  --out-sql <path>      Output SQL update file (default: ${DEFAULT_OUT_SQL})
  --gemini              Use Google Gemini API (GEMINI_API_KEY / GOOGLE_API_KEY)
  --local               Force local OpenAI-compatible LLAMA_API_URL
  --model <name>        Model name (Gemini default: gemini-2.5-flash)
  --batch-size <n>      Headlines per LLM batch (default: 20)
  --concurrency <n>     Concurrent LLM requests (default: 3)
  --limit <n>           Process only first N data rows
  --think               Enable reasoning mode on primary pass
  --no-verify           Disable targeted reasoning re-check on ambiguous rows
  --fresh               Ignore existing cache file and reprocess all rows
  -h, --help            Show help

Environment variables:
  GEMINI_API_KEY        Google Gemini API key (enables Gemini if --local not set)
  GOOGLE_API_KEY        Fallback env var for Gemini API key
  GEMINI_MODEL          Gemini model override (default: gemini-2.5-flash)
  LLAMA_API_URL         OpenAI-compatible LLM base URL (default: http://localhost:8007)
  LLAMA_API_KEY         Bearer token (default: dummy-key)
  LLM_MODEL             Optional local model name override
  LLM_TIMEOUT_MS        Request timeout in ms (default: 180000)
  TICKER_MAP            Optional company-to-ticker CSV (default: ticker_map.csv)`);
  process.exit(0);
}

const GEMINI_KEY = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '';
const GEMINI_API_BASE = (process.env.GEMINI_API_BASE ?? 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
const PROVIDER = OPTS.provider ?? (GEMINI_KEY ? 'gemini' : 'local');
const GEMINI_MODEL = OPTS.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';

if (PROVIDER === 'gemini' && !GEMINI_KEY) {
  console.error('[error] --gemini selected, but GEMINI_API_KEY (or GOOGLE_API_KEY) is not set.');
  process.exit(1);
}

const API_URL = (process.env.LLAMA_API_URL ?? 'http://localhost:8007').replace(/\/+$/, '');
const API_KEY = process.env.LLAMA_API_KEY ?? 'dummy-key';
const LLM_MODEL = OPTS.model || process.env.LLM_MODEL || '';
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 180000);
const TICKER_MAP_PATH = process.env.TICKER_MAP ?? 'ticker_map.csv';
const MAX_RETRIES = PROVIDER === 'gemini' ? 5 : 3;

/* ------------------------------------------------------------------ */
/* CSV parsing & headline sanitization                                */
/* ------------------------------------------------------------------ */

/** Parse RFC-4180 style CSV/TSV into rows of fields. */
function parseCsv(text, delim = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
  }
  return rows;
}

/**
 * Clean a headline before sending to the LLM:
 *  - Collapse newlines/tabs/control chars and special delimiter chars
 *  - Restore common dump artifact where commas/apostrophes were replaced by `_`
 */
function cleanHeadlineForLlm(raw) {
  return raw
    .replace(/[\r\n\t\u241E\u241F\u27E6\u27E7]+/g, ' ')
    .replace(/([A-Za-z0-9])_(?=\s|$)/g, '$1,')
    .replace(/\s+/g, ' ')
    .trim();
}

const normalizeForMatch = (s) => s.replace(/_/g, ' ').replace(/['’`]/g, '');

/* ------------------------------------------------------------------ */
/* Ticker reference map & deterministic validation                    */
/* ------------------------------------------------------------------ */

const NON_STOCK_BLACKLIST = new Set([
  // Major indices / ETFs / commodities / crypto / currencies / agencies
  'SPY', 'QQQ', 'DIA', 'IWM', 'VOO', 'VTI', 'IVV', 'MDY', 'SMH', 'SOXX',
  'XLF', 'XLE', 'XLK', 'XLV', 'ARKK', 'GLD', 'SLV', 'USO', 'TLT', 'IEF',
  'GBTC', 'IBIT', 'FBTC', 'BITO', 'SPX', 'NDX', 'DJI', 'RUT', 'VIX',
  'USD', 'EUR', 'JPY', 'GBP', 'CNY', 'RMB', 'CAD', 'AUD', 'NZD', 'CHF',
  'BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'WLFI', 'USDT', 'USDC',
  'FED', 'FOMC', 'FDIC', 'SEC', 'FTC', 'DOJ', 'IRS', 'HUD', 'CPI', 'PPI',
  'GDP', 'IPO', 'ETF', 'ETFS', 'CEO', 'CFO', 'CTO', 'USA', 'US', 'UK', 'EU',
  'AI', 'IT', 'EV', 'VC', 'PE', 'NYSE', 'NASDAQ',
]);

const GENERIC_EVIDENCE_BLOCKLIST = new Set([
  'target', 'cost', 'bank', 'banks', 'oil', 'gold', 'gas', 'share', 'shares',
  'stock', 'stocks', 'market', 'markets', 'fed', 'rate', 'rates', 'inflation',
  'economy', 'investor', 'investors', 'trader', 'traders', 'index', 'indices',
  'etf', 'etfs', 'futures', 'yield', 'yields', 'dollar', 'tech', 'ai', 'chip',
  'chips', 'semis', 'energy', 'utilities', 'financials', 'wall street',
  'main street', 'consumers', 'company', 'companies', 'firm', 'firms',
  'sector', 'sectors', 'price', 'prices', 'demand', 'supply', 'growth',
  'revenue', 'earnings', 'bitcoin', 'crypto', 'beijing', 'washington',
  'treasury', 'bond', 'bonds', 'housing', 'mortgage',
]);

const AMBIGUOUS_SYMBOLS = new Set([
  'ALL', 'ON', 'A', 'C', 'F', 'T', 'V', 'M', 'K', 'X', 'D', 'O', 'SO', 'ET', 'IT',
  'GO', 'NOW', 'LOW', 'KEY', 'SEE', 'TWO', 'ONE', 'ANY', 'BIG', 'ARE', 'CAN', 'FOR',
  'OUT', 'NEW', 'TOP', 'RUN', 'PLAY', 'LOVE', 'REAL', 'OPEN', 'LIFE', 'SAVE', 'FREE',
  'FAST', 'BEST', 'GOOD', 'GROW', 'HOPE', 'WORK', 'HOME', 'SHOP', 'CASH', 'BANK',
  'TECH', 'COST', 'TARGET', 'CARE', 'WELL', 'LIVE', 'TRUE', 'MORE', 'MOST', 'OVER',
  'JD', 'SNAP', 'LNG', 'NET', 'BOX', 'SQ', 'PATH', 'BILL', 'FIVE', 'NICE', 'TEAM',
]);

const COMMON_WORD_ALIASES = new Set([
  'strategy', 'cipher', 'musk', 'target', 'snap', 'lng', 'jd', 'nyt',
  'gap', 'shell', 'chase', 'ford', 'buffet', 'galaxy',
]);

const ANALYST_COMMENTATORS =
  /\b(?:morgan stanley|jpmorgan|jp morgan|goldman sachs|deutsche bank|bank of america|citigroup|citi|wells fargo|barclays|ubs|jefferies|wedbush|bernstein|piper sandler|raymond james)\b/i;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function loadTickerMap(mapPath) {
  const tickerAliases = new Map();
  const aliasEntries = [];

  function addAlias(ticker, alias) {
    const a = alias.trim();
    if (!a) return;
    const lower = a.toLowerCase();
    if (GENERIC_EVIDENCE_BLOCKLIST.has(lower)) return;
    const isSymbol = a === ticker && /^[A-Z0-9.-]+$/.test(a);
    if (isSymbol && (a.length < 2 || AMBIGUOUS_SYMBOLS.has(a))) return;
    const list = tickerAliases.get(ticker) ?? [];
    if (!list.some((x) => x.toLowerCase() === lower)) list.push(a);
    tickerAliases.set(ticker, list);
    aliasEntries.push({ alias: a, ticker, isSymbol });
  }

  if (!existsSync(mapPath)) {
    return { tickerAliases, aliasEntries, count: 0 };
  }

  const rows = parseCsv(readFileSync(mapPath, 'utf8').replace(/^\uFEFF/, ''));
  for (const row of rows.slice(1)) {
    const ticker = (row[0] ?? '').trim().toUpperCase();
    if (!ticker || ticker === 'TICKER') continue;
    addAlias(ticker, ticker);
    const company = (row[1] ?? '').trim();
    if (company) addAlias(ticker, company);
    for (const a of (row[2] ?? '').split('|')) addAlias(ticker, a);
  }
  return { tickerAliases, aliasEntries, count: tickerAliases.size };
}

const TICKER_MAP = loadTickerMap(TICKER_MAP_PATH);

function aliasRegex(alias, isSymbol) {
  const a = normalizeForMatch(alias);
  const caseSensitive = isSymbol || COMMON_WORD_ALIASES.has(alias.toLowerCase());
  return new RegExp(`(?<![A-Za-z0-9])${escapeRe(a)}s?(?![A-Za-z0-9])`, caseSensitive ? '' : 'i');
}

function findMappedTickers(headline) {
  const h = normalizeForMatch(headline);
  const found = [];
  for (const entry of TICKER_MAP.aliasEntries) {
    const m = aliasRegex(entry.alias, entry.isSymbol).exec(h);
    if (!m) continue;
    if (entry.alias.toLowerCase() === 'strategy') {
      const before = h.slice(0, m.index);
      if (m.index !== 0 && !/saylor['’]?s?\s*$/i.test(before)) continue;
    }
    if (entry.isSymbol && entry.alias === 'NYT') {
      const before = h.slice(0, m.index);
      if (/[:—-]\s*$/.test(before) && h.slice(m.index).trim().length <= 5) continue;
    }
    found.push({ ticker: entry.ticker, index: m.index });
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set();
  const out = [];
  for (const f of found) {
    if (!seen.has(f.ticker)) {
      seen.add(f.ticker);
      out.push(f.ticker);
    }
  }
  return out;
}

/**
 * Validate and normalize the LLM's ticker prediction against the headline
 * and optional ticker_map.csv. Returns `{ ticker, suspicious }`.
 */
function resolveTicker(headline, rawTicker, rawEvidence) {
  const mapped = findMappedTickers(headline);
  let t = String(rawTicker ?? '').trim().toUpperCase().replace(/^\$/, '');
  const ev = String(rawEvidence ?? '').trim();

  if (!t || t === 'NONE' || t === 'N/A' || t === '0' || t === 'NULL') {
    t = 'NULL';
  }

  // Reject invalid formats or non-stock symbols (ETFs, currencies, crypto, macro agencies)
  if (t !== 'NULL') {
    if (!/^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/.test(t) || NON_STOCK_BLACKLIST.has(t)) {
      return { ticker: mapped[0] ?? 'NULL', suspicious: true };
    }
  }

  // Reject generic evidence words (e.g. "Fed rate target" -> TGT)
  if (t !== 'NULL' && ev && GENERIC_EVIDENCE_BLOCKLIST.has(ev.toLowerCase())) {
    return { ticker: mapped[0] ?? 'NULL', suspicious: true };
  }

  // Evidence grounding: check that evidence actually appears in this headline
  if (t !== 'NULL') {
    const hNorm = normalizeForMatch(headline).toLowerCase();
    const evNorm = normalizeForMatch(ev).toLowerCase();
    const evGrounded = evNorm.length >= 2 && hNorm.includes(evNorm);

    // If ticker is known in ticker_map, verify at least one alias appears in headline
    const aliases = TICKER_MAP.tickerAliases.get(t);
    if (aliases) {
      const aliasMatched = aliases.some((a) => aliasRegex(a, false).test(normalizeForMatch(headline)));
      if (!aliasMatched) {
        return { ticker: mapped[0] ?? 'NULL', suspicious: true };
      }
    } else if (!evGrounded) {
      return { ticker: mapped[0] ?? 'NULL', suspicious: true };
    }

    // If an analyst bank is merely commenting on the broad market and no other
    // company is mentioned, avoid falsely tagging the analyst bank as the subject.
    if (
      ANALYST_COMMENTATORS.test(ev) &&
      /\b(?:stocks?|market|wall street|rally|ai stocks?|investors?)\b/i.test(headline) &&
      mapped.length <= 1
    ) {
      return { ticker: 'NULL', suspicious: true };
    }
    return { ticker: t, suspicious: false };
  }

  // LLM returned NULL — recover clear company mentions from ticker_map unless it's
  // purely an analyst bank commenting on the broad market.
  if (mapped.length > 0) {
    const first = mapped[0];
    const firstAliases = TICKER_MAP.tickerAliases.get(first) ?? [];
    const isCommentatorOnly =
      mapped.length === 1 &&
      firstAliases.some((a) => ANALYST_COMMENTATORS.test(a)) &&
      /\b(?:sees|says|watching|warns|outlook|predicts)\b/i.test(headline);
    if (!isCommentatorOnly) {
      return { ticker: first, suspicious: true };
    }
  }

  return { ticker: 'NULL', suspicious: false };
}

/* ------------------------------------------------------------------ */
/* Sentiment guardrails                                               */
/* ------------------------------------------------------------------ */

const POSITIVE_SIGNAL =
  /\b(?:rally|rallies|rallied|rallying|optimis(?:m|tic)|surge[sd]?|soar(?:s|ed|ing)?|skyrocket(?:s|ed|ing)?|rebound(?:s|ed|ing)?|upgrade[sd]?|beats? (?:estimates|expectations)|earnings beat|record high|strong demand|wins?|winning|expands?|expansion|jumps?|climb(?:s|ed|ing)?|gains?)\b/gi;
const NEGATIVE_SIGNAL =
  /\b(?:investigat(?:e|es|ed|ing|ion|ions)|probe[sd]?|probing|lawsuit[s]?|sue[sd]?|suing|scrutiny|fraud|misconduct|charged|scale[sd]? back|doubts?|tumble[sd]?|tumbling|sink(?:s|ing)?|sank|plunge[sd]?|plunging|crash(?:es|ed|ing)?|crushed|slump(?:s|ed|ing)?|slide[sd]?|sliding|collapse[sd]?|collapsing|selloff|sell-off|downgrade[sd]?|warn(?:s|ed|ing)?|warning[s]?|hawkish|rate hikes?|loss(?:es)?|shares? (?:fall|drop|sink|tumble|plunge|slide))\b/gi;
const NEGATION_RE =
  /\b(?:no|not|without|never|denies|denied|clears?|cleared|resolved|dismiss(?:es|ed)?|fails? to)\b/i;

function hasSignal(headline, regex) {
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(headline))) {
    const before = headline.slice(0, match.index).split(/\s+/).slice(-4).join(' ');
    if (!NEGATION_RE.test(before)) return true;
  }
  return false;
}

function applySentimentGuardrails(headline, sentiment) {
  const s = String(sentiment);
  if (!['1', '0', '-1'].includes(s)) return '0';
  const pos = hasSignal(headline, POSITIVE_SIGNAL);
  const neg = hasSignal(headline, NEGATIVE_SIGNAL);
  if (pos && !neg && s === '-1') return '1';
  if (neg && !pos && s === '1') return '-1';
  return s;
}

/* ------------------------------------------------------------------ */
/* LLM prompts, structured schema & client                            */
/* ------------------------------------------------------------------ */

const SYSTEM_PROMPT = [
  'You are an institutional financial-news analyst.',
  `Each input line is formatted with a bracketed 1-based index and a special unit-separator (${SEP}):`,
  `  ⟦n⟧${SEP}<headline>`,
  '',
  'For EVERY input line independently (never let neighboring headlines influence each other), output:',
  '  n : integer 1-based index matching ⟦n⟧',
  '  e : exact substring from THIS headline identifying the primary subject company/ticker, or "" if none',
  '  t : 1 major US stock ticker for that primary subject (uppercase, e.g. SCHW, NVDA, ALL), or literal "NULL" if none',
  '  s : stock-market sentiment integer: 1 (positive), 0 (neutral/mixed), or -1 (negative)',
  '',
  'SENTIMENT RULES (s):',
  '  1  (Positive): rally, surge, rebound, gains, earnings beat, upgrade, contract win, expansion, bullish catalyst.',
  ' -1  (Negative): drop, plunge, crash, selloff, outage, recall, investigation, lawsuit, fraud, scrutiny, warning, downgrade, crisis, bank failure, hawkish rate hike.',
  '  0  (Neutral): factual/educational/personal-finance advice, neutral questions/previews, mixed headlines with no clear directional tilt.',
  '',
  'TICKER RULES (t):',
  '  - Map company names & CEOs to their primary US ticker (e.g. "Charles Schwab"->SCHW, "Allstate"->ALL, "Nvidia"/"Jensen Huang"->NVDA, "Alphabet"/"Google"->GOOGL, "SanDisk"->SNDK, "Coherent"->COHR, "Stantec"->STN).',
  '  - Use "NULL" if the headline is about macro/Fed/policy/sector-wide news, crypto tokens (BTC, WLFI), currencies (USD, EUR), indices (S&P 500, Dow, Nasdaq), or ETFs (SPY, QQQ, SMH).',
  '  - Do NOT use an investment bank/analyst firm (e.g. Morgan Stanley, JPMorgan, Deutsche Bank, Jefferies) as the ticker when they are merely commenting on the broad market or another stock.',
  '  - If multiple companies appear, choose the single primary subject stock of the headline.',
  '  - Never invent or carry over a ticker from another line. e MUST appear in line n when t is not "NULL".',
  '',
  'Return strictly valid JSON matching the schema: {"items":[{"n":1,"e":"...","t":"...","s":0}, ...]}.',
].join('\n');

const BATCH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' },
          e: { type: 'string' },
          t: { type: 'string' },
          s: { type: 'integer', enum: [-1, 0, 1] },
        },
        required: ['n', 'e', 't', 's'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          n: { type: 'INTEGER' },
          e: { type: 'STRING' },
          t: { type: 'STRING' },
          s: { type: 'STRING', enum: ['-1', '0', '1'] },
        },
        required: ['n', 'e', 't', 's'],
      },
    },
  },
  required: ['items'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let supportsThinkingKwarg = true;
let supportsGeminiThinking = true;

/** Parse structured JSON response into a Map of 1-based line position -> normalized item. */
function indexBatchResponse(rawJson, rowCount) {
  const parsed = JSON.parse(rawJson);
  if (!Array.isArray(parsed?.items)) {
    throw new Error('response JSON missing items array');
  }
  const byPos = new Map();
  for (const item of parsed.items) {
    const sStr = String(item?.s ?? '').trim();
    if (
      Number.isInteger(item?.n) &&
      item.n >= 1 &&
      item.n <= rowCount &&
      ['-1', '0', '1'].includes(sStr)
    ) {
      byPos.set(item.n, { ...item, s: Number(sStr) });
    }
  }
  return byPos;
}

async function callGeminiBatch(userContent, rowCount, { think = false } = {}) {
  const url = `${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  let lastErr;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const generationConfig = {
      temperature: 0,
      maxOutputTokens: think ? Math.max(4096, rowCount * 300) : Math.max(2048, rowCount * 100),
      responseMimeType: 'application/json',
      responseSchema: GEMINI_RESPONSE_SCHEMA,
    };
    if (supportsGeminiThinking) {
      generationConfig.thinkingConfig = { thinkingBudget: think ? 2048 : 0 };
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_KEY,
        },
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: userContent }] }],
          generationConfig,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 400 && supportsGeminiThinking && /thinking/i.test(errText)) {
          supportsGeminiThinking = false;
          continue;
        }
        if (res.status === 429 || res.status === 503) {
          const retryAfterSec = Number(res.headers.get('retry-after'));
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? retryAfterSec * 1000
              : 2000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
          lastErr = new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
          await sleep(waitMs);
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = await res.json();
      const cand = data.candidates?.[0];
      const parts = cand?.content?.parts ?? [];
      const raw = parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text)
        .join('');

      if (!raw.trim()) {
        throw new Error(`empty Gemini response (finishReason=${cand?.finishReason ?? 'unknown'})`);
      }

      return indexBatchResponse(raw, rowCount);
    } catch (err) {
      lastErr = err;
      await sleep(1500 * attempt);
    }
  }
  throw lastErr;
}

async function callLocalBatch(userContent, rowCount, { think = false } = {}) {
  const payloadBase = {
    temperature: 0,
    max_tokens: think ? Math.max(2048, rowCount * 400) : Math.max(1024, rowCount * 80),
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'news_batch_labels',
        strict: true,
        schema: BATCH_RESPONSE_SCHEMA,
      },
    },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };

  if (LLM_MODEL) payloadBase.model = LLM_MODEL;

  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const body = { ...payloadBase };
    if (!think && supportsThinkingKwarg) {
      body.chat_template_kwargs = { enable_thinking: false };
    }

    try {
      const res = await fetch(`${API_URL}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 400 && !think && supportsThinkingKwarg && /chat_template_kwargs/i.test(errText)) {
          supportsThinkingKwarg = false;
          continue;
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const data = await res.json();
      const choice = data.choices?.[0];
      const raw = choice?.message?.content;
      if (!raw || !raw.trim()) {
        throw new Error(`empty completion (finish_reason=${choice?.finish_reason ?? 'unknown'})`);
      }

      return indexBatchResponse(raw, rowCount);
    } catch (err) {
      lastErr = err;
      await sleep(1000 * attempt);
    }
  }
  throw lastErr;
}

async function callLlmBatch(rowsWithIndex, options = {}) {
  const userContent = rowsWithIndex
    .map((item, pos) => `⟦${pos + 1}⟧${SEP}${cleanHeadlineForLlm(item.headline)}`)
    .join('\n');

  if (PROVIDER === 'gemini') {
    return callGeminiBatch(userContent, rowsWithIndex.length, options);
  }
  return callLocalBatch(userContent, rowsWithIndex.length, options);
}

/**
 * Process a batch reliably: if any items are missing from the LLM response
 * (e.g. truncation or skipped lines), bisect or retry the missing subset down
 * to single items so zero rows are lost.
 */
async function processBatchReliable(items, options = {}) {
  const results = new Map(); // id -> { sentiment, ticker, evidence, suspicious }
  let byPos;
  try {
    byPos = await callLlmBatch(items, options);
  } catch (err) {
    if (items.length === 1) throw err;
    const mid = Math.ceil(items.length / 2);
    const left = await processBatchReliable(items.slice(0, mid), options);
    const right = await processBatchReliable(items.slice(mid), options);
    for (const [k, v] of left) results.set(k, v);
    for (const [k, v] of right) results.set(k, v);
    return results;
  }

  const missing = [];
  items.forEach((item, pos) => {
    const hit = byPos.get(pos + 1);
    if (!hit) {
      missing.push(item);
      return;
    }
    const { ticker, suspicious } = resolveTicker(item.headline, hit.t, hit.e);
    const sentiment = applySentimentGuardrails(item.headline, hit.s);
    results.set(item.id, {
      sentiment,
      ticker,
      evidence: String(hit.e ?? '').trim(),
      suspicious,
    });
  });

  if (missing.length > 0) {
    if (missing.length === items.length && items.length === 1) {
      throw new Error(`LLM omitted singleton id=${items[0].id}`);
    }
    const subResults = await processBatchReliable(missing, options);
    for (const [k, v] of subResults) results.set(k, v);
  }

  return results;
}

/* ------------------------------------------------------------------ */
/* Concurrency pool                                                   */
/* ------------------------------------------------------------------ */

async function runPool(tasks, worker, limit) {
  let next = 0;
  const failures = [];
  async function runner() {
    while (next < tasks.length) {
      const idx = next++;
      try {
        await worker(tasks[idx], idx);
      } catch (err) {
        failures.push({ idx, error: err });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, runner));
  return failures;
}

/* ------------------------------------------------------------------ */
/* Main pipeline                                                      */
/* ------------------------------------------------------------------ */

async function main() {
  if (!existsSync(OPTS.input)) {
    console.error(`[error] input file not found: ${OPTS.input}`);
    process.exit(1);
  }

  const csvText = readFileSync(OPTS.input, 'utf8').replace(/^\uFEFF/, '');
  const firstLine = csvText.split(/\r?\n/)[0] ?? '';
  const delim =
    (firstLine.match(/\t/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? '\t' : ',';

  const parsedRows = parseCsv(csvText, delim);
  if (parsedRows.length === 0) {
    console.error(`[error] empty CSV: ${OPTS.input}`);
    process.exit(1);
  }

  const header = parsedRows[0];
  const hasHeader = /idns|news|headline|title/i.test(header.join(delim));
  let idCol = 0;
  let newsCol = 1;
  if (hasHeader) {
    const h = header.map((x) => x.trim().toLowerCase());
    const iIdx = h.findIndex((x) => x === 'idns' || x === 'id' || x === 'news_id');
    const nIdx = h.findIndex((x) => /news|headline|title/.test(x));
    if (iIdx >= 0) idCol = iIdx;
    if (nIdx >= 0) newsCol = nIdx;
  }

  const rawData = hasHeader ? parsedRows.slice(1) : parsedRows;
  const allItems = rawData
    .map((r) => ({ id: (r[idCol] ?? '').trim(), headline: (r[newsCol] ?? '').trim() }))
    .filter((x) => x.id && x.headline)
    .slice(0, OPTS.limit);

  const llmDesc = PROVIDER === 'gemini' ? `Gemini (${GEMINI_MODEL})` : `Local (${API_URL})`;
  console.log(`[info] input: ${OPTS.input} (${allItems.length} rows)`);
  console.log(`[info] LLM: ${llmDesc} | batch=${OPTS.batchSize} | concurrency=${OPTS.concurrency} | think=${OPTS.think}`);
  console.log(`[info] ticker_map: ${TICKER_MAP.count} tickers loaded`);

  const cachePath = `${OPTS.outTxt}.cache.jsonl`;
  const cache = new Map();
  if (!OPTS.fresh && existsSync(cachePath)) {
    for (const line of readFileSync(cachePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (
          rec.v === PROMPT_VERSION &&
          (!rec.provider || rec.provider === PROVIDER) &&
          rec.id &&
          rec.headline
        ) {
          cache.set(rec.id, rec);
        }
      } catch {
        /* ignore incomplete line */
      }
    }
    if (cache.size > 0) {
      console.log(`[resume] loaded ${cache.size} cached rows from ${cachePath}`);
    }
  }

  const pending = allItems.filter((item) => {
    const hit = cache.get(item.id);
    return !hit || hit.headline !== item.headline;
  });

  const tStart = Date.now();
  const cacheStream = createWriteStream(cachePath, { flags: OPTS.fresh ? 'w' : 'a' });

  if (pending.length > 0) {
    const batches = [];
    for (let i = 0; i < pending.length; i += OPTS.batchSize) {
      batches.push(pending.slice(i, i + OPTS.batchSize));
    }

    console.log(`[info] processing ${pending.length} pending rows in ${batches.length} batch(es)...`);
    let completedBatches = 0;

    const failures = await runPool(
      batches,
      async (batch) => {
        const t0 = Date.now();
        const resMap = await processBatchReliable(batch, { think: OPTS.think });
        for (const item of batch) {
          const r = resMap.get(item.id);
          if (!r) continue;
          const rec = {
            v: PROMPT_VERSION,
            provider: PROVIDER,
            id: item.id,
            headline: item.headline,
            sentiment: r.sentiment,
            ticker: r.ticker,
            evidence: r.evidence,
            suspicious: r.suspicious,
          };
          cache.set(item.id, rec);
          cacheStream.write(`${JSON.stringify(rec)}\n`);
        }
        completedBatches++;
        const dt = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `[batch ${completedBatches}/${batches.length}] ${batch.length} rows in ${dt}s ` +
            `(${(batch.length / Math.max(0.1, Number(dt))).toFixed(1)} rows/s)`,
        );
      },
      OPTS.concurrency,
    );

    if (failures.length > 0) {
      console.error(`[warn] ${failures.length} batch(es) had errors:`);
      for (const f of failures.slice(0, 5)) {
        console.error(`  batch #${f.idx + 1}: ${f.error.message}`);
      }
    }
  } else {
    console.log('[info] all rows already cached — skipping primary LLM pass');
  }

  // Targeted verification pass with reasoning on flagged/suspicious rows
  if (OPTS.verify && !OPTS.think) {
    const flagged = allItems.filter((item) => {
      const rec = cache.get(item.id);
      if (!rec) return true;
      const mixed =
        hasSignal(item.headline, POSITIVE_SIGNAL) && hasSignal(item.headline, NEGATIVE_SIGNAL);
      return rec.suspicious || mixed;
    });

    if (flagged.length > 0) {
      const verifyBatchSize = Math.min(10, OPTS.batchSize);
      const vBatches = [];
      for (let i = 0; i < flagged.length; i += verifyBatchSize) {
        vBatches.push(flagged.slice(i, i + verifyBatchSize));
      }
      console.log(`[verify] re-checking ${flagged.length} ambiguous/flagged row(s) with reasoning...`);
      let changed = 0;
      await runPool(
        vBatches,
        async (batch) => {
          const resMap = await processBatchReliable(batch, { think: true });
          for (const item of batch) {
            const r = resMap.get(item.id);
            if (!r) continue;
            const prev = cache.get(item.id);
            if (!prev || prev.sentiment !== r.sentiment || prev.ticker !== r.ticker) {
              changed++;
            }
            const rec = {
              v: PROMPT_VERSION,
              provider: PROVIDER,
              id: item.id,
              headline: item.headline,
              sentiment: r.sentiment,
              ticker: r.ticker,
              evidence: r.evidence,
              suspicious: false,
              verified: true,
            };
            cache.set(item.id, rec);
            cacheStream.write(`${JSON.stringify(rec)}\n`);
          }
        },
        Math.min(2, OPTS.concurrency),
      );
      console.log(`[verify] complete — refined ${changed} row(s)`);
    }
  }

  await new Promise((resolve) => cacheStream.end(resolve));

  // Build final output files in exact input order
  const txtLines = [];
  const sqlLines = [];
  const stats = { pos: 0, neu: 0, neg: 0, withTick: 0, missing: 0 };

  for (const item of allItems) {
    const rec = cache.get(item.id);
    if (!rec) stats.missing++;
    const sentiment = rec?.sentiment ?? '0';
    const ticker = rec?.ticker ?? 'NULL';

    if (sentiment === '1') stats.pos++;
    else if (sentiment === '-1') stats.neg++;
    else stats.neu++;
    if (ticker !== 'NULL') stats.withTick++;

    txtLines.push(`${item.id} ${sentiment} ${ticker}`);

    const safeId = item.id.replace(/'/g, "''");
    const tickSql = ticker === 'NULL' ? 'NULL' : `'${ticker.replace(/'/g, "''")}'`;
    sqlLines.push(
      `UPDATE newsdepot SET baro = '${sentiment}', tick = ${tickSql} WHERE idns = '${safeId}';`,
    );
  }

  writeFileSync(OPTS.outTxt, txtLines.join('\n') + '\n', 'utf8');
  writeFileSync(OPTS.outSql, sqlLines.join('\n') + '\n', 'utf8');

  const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
  console.log('\n' + '='.repeat(60));
  console.log(`Processed: ${allItems.length} rows in ${elapsed}s`);
  console.log(`Sentiment: +1=${stats.pos}, 0=${stats.neu}, -1=${stats.neg}`);
  console.log(`Tickers:   ${stats.withTick} matched, ${allItems.length - stats.withTick} NULL`);
  if (stats.missing > 0) console.log(`Missing:   ${stats.missing}`);
  console.log(`Wrote:     ${OPTS.outTxt}`);
  console.log(`Wrote:     ${OPTS.outSql}`);
  console.log('='.repeat(60));
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
