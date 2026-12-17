/**
 * sentiment.mjs — batch sentiment + ticker tagging via llama.cpp or
 * commercial LLM APIs (Claude, ChatGPT, Grok).
 *
 * Usage:
 *   node sentiment.mjs                    # query TrailBase for baro IS NULL, process
 *   node sentiment.mjs custom.csv         # process custom.csv directly
 *   node sentiment.mjs --help
 *
 * Env:
 *   LLAMA_API_URL     (default http://888.999.23.9:8000)
 *   LLAMA_API_KEY     (default 12345678)
 *   TRAILBASE_URL     (default http://888.999.23.9:8000)
 *   TRAILBASE_USR     (default devop)
 *   TRAILBASE_PAS     (default 12345678)
 *
 * Outputs:
 *   _newsdumpt.csv    — records fetched from TrailBase (when no CSV arg)
 *   _sentiment.txt    — `news_id sentiment tick` (one SPACE between columns)
 *   _newsupdat.sql    — UPDATE newsdepot SET baro/metr, tick WHERE idns = ...
 */
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';

const API_URL = (process.env.LLAMA_API_URL ?? 'http://localhost:8007').replace(/\/+$/, '');
const API_KEY = process.env.LLAMA_API_KEY ?? 'dummy-key';

/* TrailBase credentials */
const TB_URL = (process.env.TRAILBASE_URL ?? 'http://localhost:8001').replace(/\/+$/, '');
const TB_USER = process.env.TRAILBASE_USR ?? 'dummy-user';
const TB_PASS = process.env.TRAILBASE_PAS ?? 'dummy-pass';

/* Detect commercial LLM providers (Claude, ChatGPT, Grok) — these use
 * "metr" for the sentiment column instead of "baro". Placeholder logic;
 * the actual API call format would differ in a real implementation. */
const isCommercialProvider = /claude|chatgpt|openai|grok|xai/i.test(API_URL);
const SENTIMENT_COL = isCommercialProvider ? 'metr' : 'baro';

const args = process.argv.slice(2);
const isSymbolsOnly = args.includes('--symbols-only') || args.includes('--symbols');
const csvArgs = args.filter((a) => !a.startsWith('-'));

if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: node sentiment.mjs [options] [csv-file]

Options:
  --symbols-only    Extract only stock tickers, skip sentiment analysis.
                    Writes _symbols.txt and _tickupdat.sql instead.

  (no arg)          Query TrailBase for baro IS NULL, save to _newsdumpt.csv, process
  csv-file          Process the given CSV file directly
  -h,--help         Show this help

Env: LLAMA_API_URL (default http://localhost:8007),
     LLAMA_API_KEY (default 12345678),
     REVIEW_API_URL (optional second-opinion LLM for uncertain rows),
     REVIEW_API_KEY (defaults to LLAMA_API_KEY),
     LLM_TIMEOUT_MS (default 300000),
     TRAILBASE_URL (default http://localhost:8001),
     TRAILBASE_USR (default devop),
     TRAILBASE_PAS (default 12345678)`);
  process.exit(0);
}
if (csvArgs.length > 1) {
  console.error(`[error] too many arguments — expected at most 1 csv-file (try --help)`);
  process.exit(1);
}

const CSV_PATH = csvArgs.length === 1 ? csvArgs[0] : null; // null = query TrailBase
const DUMP_CSV = '_newsdumpt.csv';
const OUT_TXT = '_sentiment.txt';
const OUT_SQL = '_newsupdat.sql';
const OUT_SYMS_TXT = '_symbols.txt';
const OUT_SYMS_SQL = '_tickupdat.sql';
const MAX_RETRIES = 3;

/* ------------------------------------------------------------------ */
/* CSV parsing (UTF-8, quoted fields with embedded commas/quotes)     */
/* ------------------------------------------------------------------ */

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
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Prompt + schema                                                     */
/* ------------------------------------------------------------------ */

/** Batch size: smaller batches keep each headline's context isolated and
 *  reduce cross-item priming (ticker leakage between headlines), at the
 *  cost of a few more requests. */
const BATCH_SIZE = Number(process.env.BATCH_SIZE ?? 50);
/** Symbol pass runs in smaller sub-batches: per-headline attention is what
 *  ticker accuracy needs, and symbol output is tiny. */
const SYMBOL_BATCH_SIZE = Number(process.env.SYMBOL_BATCH_SIZE ?? 25);
/** Concurrent in-flight requests (llama.cpp serializes prefill; >4 hurts). */
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 3);
/** Reviewer LLM (second opinion on uncertain rows). Empty = disabled. */
const REVIEW_API_URL = (process.env.REVIEW_API_URL ?? '').replace(/\/+$/, '');
const REVIEW_API_KEY = process.env.REVIEW_API_KEY ?? API_KEY;
const REVIEW_BATCH_SIZE = Number(process.env.REVIEW_BATCH_SIZE ?? 50);
const REVIEW_CONCURRENCY = Number(process.env.REVIEW_CONCURRENCY ?? 2);
/** Per-request timeout so a stalled server can't hang the run forever. */
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 300000);
/** Bump when prompts/guardrails change, so stale cached labels are redone. */
const PROMPT_VERSION = '5';

const SYSTEM_PROMPT_SINGLE = [
  'You are a financial-news sentiment labeler.',
  'Classify the sentiment of the single headline the user sends.',
  'Label from the perspective of a stock-market investor:',
  '  1  = clearly favorable for the company/market (rally, optimism, gains,',
  '       beats, upgrade, win, expansion, growth, rebound)',
  '  0  = neutral/factual/mixed, no clear directional signal',
  '  -1 = clearly unfavorable/risky (investigation, lawsuit, scrutiny,',
  '       decline, loss, warning, downgrade, fraud, hawkish policy)',
  'Output exactly one line: <sentiment> <symbol>',
  '  symbol: the single most relevant stock ticker mentioned in the',
  '    headline (uppercase letters, e.g. BMY); use 0 if none.',
  '    Stock tickers only — never currency codes (USD, NZD, EUR, JPY)',
  '    or index names (S&P 500, Nikkei); if only those appear, use 0.',
  '',
  'IMPORTANT RULES:',
  '  - Judge the EVENT, not just the topic. A factual headline about an',
  '    investigation, probe, lawsuit, fraud, or regulatory scrutiny is -1.',
  '  - A rally, surge, optimism, upgrade, earnings beat, or growth is +1.',
  '  - Do not flip a clear word: "rally" and "optimism" are positive;',
  '    "investigating" and "scrutiny" are negative.',
  '  - If the headline has one clear directional signal, follow it.',
  '',
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  '  "Nasdaq Futures Rally on Renewed AI Optimism" -> 1',
  '  "Stock rises on strong earnings beat" -> 1',
  '  "HUD investigating SouthState over mortgage lending" -> -1',
  '  "Nvidia Shares Fall as Jensen Huang Faces Scrutiny" -> -1',
  '  "GameStop Stock Tumbles After the Close" -> -1',
  '  "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  '  "How the Fed just crushed the stock market" -> -1',
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  '  "Stock trending after hours: what\'s going on" -> 0',
  '  "Official emails central bank urging lower rates" -> 0',
  '  "Market flat ahead of Fed decision" -> 0',
  '',
  'Negative news includes: stock declines, regulatory investigations,',
  'lawsuits, political criticism, slams/threats, economic contraction,',
  'rate hikes framed as bad news, market warnings, losses, selloffs.',
  'Positive news includes: wins, gains, growth, expansions, rallies,',
  'optimism, upgrades, earnings beats.',
  'Everything else (factual updates, plain announcements) is 0.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
  'Your final answer MUST be a JSON object of the form {"line": "<sentiment> <symbol>"}.',
  'Put the single result line inside the "line" string.',
].join('\n');

/**
 * Batch prompt: each headline is labelled independently by its number.
 * The numbering plus the explicit "classify each on its own" rule keeps
 * cross-item priming from leaking between rows.
 */
const SYSTEM_PROMPT_BATCH = [
  'You are a financial-news sentiment labeler.',
  'The user sends numbered headlines, one per line: <n>|<headline>.',
  'Classify EACH headline INDEPENDENTLY on its own merits — never let',
  'the tone of a neighbouring headline influence another.',
  'Label from the perspective of a stock-market investor:',
  '  1  = clearly favorable for the company/market (rally, optimism, gains,',
  '       beats, upgrade, win, expansion, growth, rebound)',
  '  0  = neutral/factual/mixed, no clear directional signal',
  '  -1 = clearly unfavorable/risky (investigation, lawsuit, scrutiny,',
  '       decline, loss, warning, downgrade, fraud, hawkish policy)',
  'Output exactly one line per input line, in the same order:',
  '<n><TAB><sentiment><TAB><symbol>',
  '  symbol: the single most relevant stock ticker in that headline',
  '    (uppercase letters, e.g. BMY); use 0 if none.',
  '    Stock tickers only — never currency codes (USD, NZD, EUR, JPY)',
  '    or index names (S&P 500, Nikkei); if only those appear, use 0.',
  '',
  'IMPORTANT RULES:',
  '  - Judge the EVENT, not just the topic. A factual headline about an',
  '    investigation, probe, lawsuit, fraud, or regulatory scrutiny is -1.',
  '  - A rally, surge, optimism, upgrade, earnings beat, or growth is +1.',
  '  - Do not flip a clear word: "rally" and "optimism" are positive;',
  '    "investigating" and "scrutiny" are negative.',
  '  - If the headline has one clear directional signal, follow it.',
  '',
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  '  "Nasdaq Futures Rally on Renewed AI Optimism" -> 1',
  '  "Stock rises on strong earnings beat" -> 1',
  '  "HUD investigating SouthState over mortgage lending" -> -1',
  '  "Nvidia Shares Fall as Jensen Huang Faces Scrutiny" -> -1',
  '  "GameStop Stock Tumbles After the Close" -> -1',
  '  "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  '  "How the Fed just crushed the stock market" -> -1',
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  "  \"Stock trending after hours: what's going on\" -> 0",
  '  "Official emails central bank urging lower rates" -> 0',
  '  "Market flat ahead of Fed decision" -> 0',
  '',
  'Negative news includes: stock declines, regulatory investigations,',
  'lawsuits, political criticism, slams/threats, economic contraction,',
  'rate hikes framed as bad news, market warnings, losses, selloffs.',
  'Positive news includes: wins, gains, growth, expansions, rallies,',
  'optimism, upgrades, earnings beats.',
  'Everything else (factual updates, plain announcements) is 0.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
  'Your final answer MUST be a JSON object of the form {"results": "<labeled lines>"}.',
  'Put EVERY labeled line inside the "results" string, one per line, nothing else.',
].join('\n');

/**
 * Sentiment-only batch prompt: no ticker task, so ticker extraction cannot
 * leak into sentiment labeling and vice versa. Pair with SYSTEM_PROMPT_BATCH_SYMS.
 */
const SYSTEM_PROMPT_BATCH_SENT = [
  'You are a financial-news sentiment labeler.',
  'The user sends numbered headlines, one per line: <n>|<headline>.',
  'Classify EACH headline INDEPENDENTLY — never let the tone of a',
  'neighbouring headline influence another.',
  'Label from the perspective of a stock-market investor:',
  '  1  = clearly favorable for the company/market (rally, optimism, gains,',
  '       beats, upgrade, win, expansion, growth, rebound)',
  '  0  = neutral/factual/mixed, no clear directional signal',
  '  -1 = clearly unfavorable/risky (investigation, lawsuit, scrutiny,',
  '       fraud, charges, decline, loss, warning, downgrade, scale-back,',
  '       doubts, selloff, hawkish policy)',
  'Output exactly one line per input line, in the same order:',
  '<n><TAB><sentiment>',
  '',
  'IMPORTANT RULES:',
  '  - Judge the EVENT, not just the topic. A factual headline about an',
  '    investigation, probe, lawsuit, fraud, charges, or regulatory',
  '    scrutiny is -1.',
  '  - Scale-backs, doubts, recalls, outages, and write-downs are -1.',
  '  - A rally, surge, optimism, upgrade, earnings beat, or growth is +1.',
  '  - Mixed news (product news alongside a settlement, for example) is 0',
  '    unless one side clearly dominates.',
  '',
  'Calibration examples (headline -> sentiment):',
  '  "Nasdaq Futures Rally on Renewed AI Optimism" -> 1',
  '  "Stock rises on strong earnings beat" -> 1',
  '  "Company wins contracts, expands operations" -> 1',
  '  "Apple Scales Back Vision Pro Sales Raising Doubts About Headset\'s Future" -> -1',
  '  "Former WH Smith directors charged with fraud" -> -1',
  '  "HUD investigating SouthState over mortgage lending" -> -1',
  '  "GameStop Stock Tumbles After the Close" -> -1',
  '  "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  '  "How the Fed just crushed the stock market" -> -1',
  '  "Google will let schools switch off AI in Search after $1B FTC settlement" -> 0',
  '  "Stock trending after hours: what\'s going on" -> 0',
  '  "Company announces scheduled maintenance window" -> 0',
  '  "Market flat ahead of Fed decision" -> 0',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
  'Your final answer MUST be a JSON object of the form {"results": "<labeled lines>"}.',
  'Put EVERY labeled line inside the "results" string, one per line, nothing else.',
].join('\n');

/**
 * Symbol-only prompts — ticker extraction without sentiment.
 */
const SYSTEM_PROMPT_SINGLE_SYMS = [
  'You are a stock-ticker extractor for financial news.',
  'Given a single headline, identify the MOST RELEVANT stock ticker',
  'and output exactly one line:',
  '  <symbol>',
  '  The symbol must be a valid US stock ticker (uppercase letters,',
  '  e.g. BMY, NVDA, AMD). Output 0 if no valid stock ticker applies.',
  '',
  'STRICT RULES:',
  '  - Company names mentioned in headlines ARE valid tickers:',
  '    "Apple" -> AAPL, "Nvidia" -> NVDA, "AMD" -> AMD,',
  '    "GameStop" -> GME, "Tesla" -> TSLA, "Microsoft" -> MSFT,',
  '    "Wells Fargo" -> WFC, "Amazon" -> AMZN, "Google" -> GOOGL',
  '  - Handle possessive forms: "AMDs" -> AMD, "Nvidias" -> NVDA',
  '  - NEVER output currency codes: USD, NZD, EUR, JPY -> use 0',
  '  - NEVER output index names: S&P 500, Nikkei, Dow Jones -> use 0',
  '  - If only a sector or theme is mentioned (e.g. "chips", "banks"),',
  '    use 0 unless a specific company is clearly the subject.',
  '  - If multiple tickers appear, pick the MOST relevant one',
  '    (the subject of the headline, not a passing mention).',
  '  - NEVER guess or hallucinate a ticker not in the headline.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
  'Your final answer MUST be a JSON object of the form {"line": "<symbol>"}.',
  'Put the single symbol inside the "line" string.',
].join('\n');

const SYSTEM_PROMPT_BATCH_SYMS = [
  'You are a stock-ticker extractor for financial news.',
  'The user sends numbered headlines, one per line: <n>|<headline>.',
  'Output exactly one line per input line, in the same order:',
  '  <n><TAB><symbol><TAB><evidence>',
  '  symbol:   a valid US stock ticker (uppercase, e.g. BMY, NVDA), or 0',
  '  evidence: the EXACT word/phrase from THIS headline that the symbol is',
  '            based on (company name, ticker, or key person, e.g. "Nvidia",',
  '            "Jensen Huang", "Apple"). Output 0 for both symbol and',
  '            evidence when no valid ticker applies.',
  '',
  'STRICT RULES:',
  '  - evidence MUST be a substring of the headline you are labeling.',
  '    Never use evidence from another headline.',
  '  - Company names map to their tickers:',
  '    "Apple" -> AAPL, "Nvidia"/"Jensen Huang" -> NVDA, "AMD" -> AMD,',
  '    "GameStop" -> GME, "Tesla"/"Elon Musk" -> TSLA,',
  '    "Microsoft" -> MSFT, "Wells Fargo" -> WFC, "Amazon" -> AMZN,',
  '    "Google"/"Alphabet" -> GOOGL, "Meta"/"Zuckerberg" -> META,',
  '    "Micron" -> MU, "Broadcom" -> AVGO, "Oracle" -> ORCL,',
  '    "Palantir" -> PLTR, "Super Micro" -> SMCI, "Arm" -> ARM,',
  '    "CoreWeave" -> CRWV, "Samsara" -> IVR, "Intel" -> INTC,',
  '    "Morgan Stanley" -> MS, "Berkshire Hathaway"/"Warren Buffett" -> BRK.B',
  '  - Handle possessive forms: "AMDs" -> AMD, "Nvidias" -> NVDA',
  '  - Common English words are NOT evidence unless clearly the company:',
  '    "target", "cost", "bank", "oil", "gold", "share", "stock", "market",',
  '    "fed", "rates", "inflation" -> 0 (e.g. "the Fed rate target" is NOT',
  '    Target Corp; only "Target stores"/"Target Corp" -> TARGET).',
  '  - NEVER output ETFs, funds, or indices: SMH, SPY, QQQ, IVV, GLD,',
  '    S&P 500, Nasdaq, Dow Jones -> 0',
  '  - NEVER output currency codes: USD, NZD, EUR, JPY -> 0',
  '  - Sector/theme only ("chips", "banks", "AI") -> 0 unless a specific',
  '    company is clearly the subject of THAT headline.',
  '  - If multiple companies appear, pick the SUBJECT of the headline.',
  '  - NEVER guess: if unsure, output 0 with evidence 0.',
  '  - Classify EACH headline independently.',
  '',
  'Examples (headline -> output):',
  '  "Nvidia stock sinks 5%" -> <n>\tNVDA\tNvidia',
  '  "Fed keeps rates at target level" -> <n>\t0\t0',
  '  "Inflation above the Fed\'s target" -> <n>\t0\t0',
  '  "Apple Scales Back Vision Pro Sales" -> <n>\tAAPL\tApple',
  '  "Oil prices plunge" -> <n>\t0\t0',
  '  "Micron Reports on Thursday. History Says What Sandisk Stock Usually Does the Day After." -> <n>\tMU\tMicron',
  '  "What Jefferies Sees in Alibaba (BABA) Despite Weak Consumers" -> <n>\tBABA\tAlibaba',
  '  "Update: Dow Ends 5-Day Losing Streak in Tech-Led Wall Street Rebound" -> <n>\t0\t0',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
  'Your final answer MUST be a JSON object of the form {"results": "<labeled lines>"}.',
  'Put EVERY labeled line inside the "results" string, one per line, nothing else.',
].join('\n');

const RESPONSE_SCHEMA_LINE = {
  type: 'object',
  properties: { line: { type: 'string' } },
  required: ['line'],
  additionalProperties: false,
};

const RESPONSE_SCHEMA_RESULTS = {
  type: 'object',
  properties: { results: { type: 'string' } },
  required: ['results'],
  additionalProperties: false,
};

/* ------------------------------------------------------------------ */
/* LLM call                                                            */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One chat completion. `mode` selects the prompt/schema pair:
 *  - 'single'   : one headline in, one "<sentiment> <symbol>" line out
 *  - 'batch'    : numbered headlines in, numbered result lines out
 *  - 'single_sym': one headline in, one "<symbol>" line out
 *  - 'batch_sym' : numbered headlines in, numbered "<n><TAB><symbol>" lines out
 */
async function llmOnce(userContent, mode) {
  const batch = mode === 'batch' || mode === 'batch_sym' || mode === 'batch_sent';
  const res = await fetch(`${API_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    body: JSON.stringify({
      // Greedy decoding for consistent, deterministic sentiment labels.
      // Sentiment classification is a precision task, not a creative one.
      temperature: 0,
      // batch: ~220 rows x ~10 output tokens, plus headroom
      max_tokens: batch ? 8192 : 64,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: batch ? 'results' : 'line',
          strict: true,
          schema: batch ? RESPONSE_SCHEMA_RESULTS : RESPONSE_SCHEMA_LINE,
        },
      },
      messages: [
        {
          role: 'system',
          content:
            mode === 'batch' ? SYSTEM_PROMPT_BATCH
            : mode === 'batch_sym' ? SYSTEM_PROMPT_BATCH_SYMS
            : mode === 'batch_sent' ? SYSTEM_PROMPT_BATCH_SENT
            : mode === 'single_sym' ? SYSTEM_PROMPT_SINGLE_SYMS
            : SYSTEM_PROMPT_SINGLE,
        },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'length') {
    console.warn('[llm] response truncated at max_tokens — some rows may be missing');
  }
  const raw = choice?.message?.content;
  if (!raw) throw new Error('empty completion');
  const parsed = JSON.parse(raw);
  const text = (batch ? parsed.results : parsed.line) ?? '';
  if (!text.trim()) {
    // Some reasoning models finish with an empty structured field when the
    // prompt is long; treat it as a failed attempt so the retry kicks in.
    throw new Error('empty results in completion');
  }
  return text;
}

async function callLlm(userContent, mode = 'single') {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await llmOnce(userContent, mode);
    } catch (err) {
      lastErr = err;
      console.error(`[llm] ${mode} attempt ${attempt}/${MAX_RETRIES} failed: ${err.message}`);
      await sleep(2000 * attempt);
    }
  }
  throw lastErr;
}

/* ---- reviewer LLM (second opinion on uncertain rows) ------------------ */

const SYSTEM_PROMPT_REVIEW = [
  'You are a financial-news sentiment reviewer giving a second opinion.',
  'The user sends numbered headlines, one per line: <n>|<headline>.',
  'Label EACH headline INDEPENDENTLY from a stock-market investor view:',
  '  1 = positive, 0 = neutral, -1 = negative.',
  'Judge the EVENT, not the topic:',
  '  -1: investigations, probes, lawsuits, scrutiny, fraud, fines, declines,',
  '      losses, warnings, downgrades, slams, selloffs, rate hikes.',
  '  +1: rallies, optimism, upgrades, earnings beats, growth, wins,',
  '      expansions, rebounds.',
  '   0: plain factual updates with no clear direction.',
  'Output exactly one line per input line, in the same order:',
  '<n><TAB><sentiment>',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
].join('\n');

/** Parse a reviewer line: "<n><TAB><sentiment>". */
function parseReviewLine(line) {
  const parts = line.trim().split(/[\t ]+/);
  if (parts.length < 2) return null;
  const n = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(n)) return null;
  if (!['1', '0', '-1'].includes(parts[1])) return null;
  return { n, sentiment: parts[1] };
}

function parseReviewOutput(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hit = parseReviewLine(line);
    if (hit) map.set(hit.n, hit);
  }
  return map;
}

async function callReviewer(userContent) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(`${REVIEW_API_URL}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${REVIEW_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'review',
          temperature: 0,
          max_tokens: 8192,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT_REVIEW },
            { role: 'user', content: userContent },
          ],
        }),
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      const choice = data.choices?.[0];
      if (choice?.finish_reason === 'length') {
        console.warn('[review] response truncated at max_tokens — partial results');
      }
      const raw = choice?.message?.content;
      if (!raw) throw new Error('empty completion');
      return raw;
    } catch (err) {
      lastErr = err;
      console.error(`[review] attempt ${attempt}/${MAX_RETRIES} failed: ${err.message}`);
      await sleep(2000 * attempt);
    }
  }
  throw lastErr;
}

/** Parse a result line: "<n>\t<sentiment>\t<symbol>" (tab or spaces). */
function parseResultLine(line) {
  const parts = line.trim().split(/[\t ]+/);
  if (parts.length < 3) return null;
  const n = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(n)) return null;
  const sentiment = parts[1];
  const symbol = parts[2].toUpperCase();
  return {
    n,
    sentiment: ['1', '0', '-1'].includes(sentiment) ? sentiment : '0',
    symbol: /^[A-Z0-9.]{1,6}$/.test(symbol) ? symbol : '0',
  };
}

/** Parse a whole batch response into a Map of line number -> result. */
function parseBatchOutput(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hit = parseResultLine(line);
    if (hit) map.set(hit.n, hit);
  }
  return map;
}

/** Parse a sentiment-only batch line: "<n><TAB><sentiment>". */
function parseSentResultLine(line) {
  const parts = line.trim().split(/[\t ]+/);
  if (parts.length < 2) return null;
  const n = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(n)) return null;
  if (!['1', '0', '-1'].includes(parts[1])) return null;
  return { n, sentiment: parts[1] };
}

function parseSentBatchOutput(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hit = parseSentResultLine(line);
    if (hit) map.set(hit.n, hit);
  }
  return map;
}

/* ---- symbol-only parsers --------------------------------------------- */

/** Parse a single-symbol result line: just "<symbol>". */
function parseSymLine(line) {
  const s = line.trim().toUpperCase();
  return /^[A-Z0-9.]{1,6}$/.test(s) ? s : '0';
}

/** Parse a batch symbol result line: "<n><TAB><symbol>[\t<evidence>]". */
function parseSymResultLine(line) {
  const parts = line.trim().split(/[\t ]+/);
  if (parts.length < 2) return null;
  const n = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(n)) return null;
  const symbol = parts[1].toUpperCase();
  return {
    n,
    symbol: /^[A-Z0-9.-]{1,7}$/.test(symbol) ? symbol : '0',
    evidence: parts.slice(2).join(' '),
  };
}

/** Parse a whole batch symbol response into a Map of line number -> symbol. */
function parseBatchSymOutput(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const hit = parseSymResultLine(line);
    if (hit) map.set(hit.n, hit);
  }
  return map;
}

/* ---- high-confidence sentiment guardrails ----------------------------
 * The LLM occasionally flips an obvious word (e.g. "rally" -> -1, or
 * "investigating" -> +1). These narrow, high-precision overrides correct
 * only unambiguous signals and leave mixed/ambiguous headlines to the LLM.
 * They are applied to both fresh and cached results.
 */
const POSITIVE_SIGNAL =
  /\b(?:rally|rallies|rallied|rallying|optimis(?:m|tic)|surge[sd]?|soar(?:s|ed|ing)?|skyrocket(?:s|ed|ing)?|rebound(?:s|ed|ing)?|upgrade[sd]?|beats? (?:estimates|expectations)|earnings beat|record high|strong demand|wins?|winning|expands?|expansion|growth|jumps?|climb(?:s|ed|ing)?|gains?)\b/gi;
const NEGATIVE_SIGNAL =
  /\b(?:investigat(?:e|es|ed|ing|ion|ions)|probe[sd]?|probing|lawsuit[s]?|sue[sd]?|suing|scrutiny|fraud|misconduct|charged|scale[sd]? back|doubts?|tumble[sd]?|tumbling|sink(?:s|ing)?|sank|plunge[sd]?|plunging|crash(?:es|ed|ing)?|crushed|slump(?:s|ed|ing)?|slide[sd]?|sliding|collapse[sd]?|collapsing|selloff|sell-off|downgrade[sd]?|warn(?:s|ed|ing)?|warning[s]?|hawkish|rate hikes?|loss(?:es)?|shares? (?:fall|drop|sink|tumble|plunge|slide))\b/gi;
const NEGATION_RE = /\b(?:no|not|without|never|denies|denied|clears?|cleared|resolved|dismiss(?:es|ed)?|fails? to)\b/i;

/** True if regex matches at least once without a nearby negation. */
function hasSignal(headline, regex) {
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(headline))) {
    const before = headline.slice(0, match.index).split(/\s+/).slice(-4).join(' ');
    if (!NEGATION_RE.test(before)) return true;
  }
  return false;
}

/** Correct only unambiguous one-sided signals; leave mixed cases to the LLM. */
function applySentimentGuardrails(headline, sentiment) {
  const positive = hasSignal(headline, POSITIVE_SIGNAL);
  const negative = hasSignal(headline, NEGATIVE_SIGNAL);
  if (positive && !negative) return '1';
  if (negative && !positive) return '-1';
  return sentiment;
}

/* ---- ticker validation ------------------------------------------------
 * Deterministic post-checks on the symbol pass. The LLM sometimes leaks a
 * ticker from a neighbouring headline or maps a common English word to a
 * ticker ("Fed's target" -> TARGET). A hit is only kept when its evidence
 * word actually appears in THIS headline and is not a generic word, and
 * ETFs/funds/indices are never stocks. */
const SYMBOL_BLACKLIST = new Set([
  'SMH', 'SPY', 'QQQ', 'IVV', 'VOO', 'VTI', 'DIA', 'IWM', 'MDY', 'ONEO',
  'GLD', 'SLV', 'TLT', 'IEF', 'USO', 'GBTC', 'IBIT', 'FBTC', 'BITO',
  'ARKK', 'XLF', 'XLE', 'XLK', 'SOXX',
]);
const EVIDENCE_BLOCKLIST = new Set([
  'target', 'cost', 'bank', 'banks', 'oil', 'gold', 'gas', 'shares', 'share',
  'stock', 'stocks', 'market', 'markets', 'fed', 'rates', 'rate', 'inflation',
  'economy', 'investors', 'traders', 'index', 'indices', 'etf', 'etfs',
  'futures', 'yield', 'yields', 'dollar', 'tech', 'ai', 'chips', 'chip',
  'semis', 'energy', 'utilities', 'financials', 'wall street', 'main street',
  'consumers', 'shoppers', 'companies', 'firm', 'firms', 'sector', 'sectors',
  'prices', 'price', 'demand', 'supply', 'growth', 'revenue', 'earnings',
]);

/** Validate a symbol-pass hit against the headline. Returns '0' on failure. */
function validateSymbol(headline, symbol, evidence) {
  if (!symbol || symbol === '0') return '0';
  if (SYMBOL_BLACKLIST.has(symbol)) return '0';
  const ev = (evidence ?? '').trim();
  if (!ev || ev === '0') return '0';
  if (EVIDENCE_BLOCKLIST.has(ev.toLowerCase())) return '0';
  if (!headline.toLowerCase().includes(ev.toLowerCase())) return '0';
  return symbol;
}

/* ---- company-name -> ticker mapping -----------------------------------
 * ticker_map.csv: columns ticker,company,aliases (aliases split by |).
 * When the headline unambiguously names a company, its ticker comes from
 * this map deterministically — no LLM needed. Generic-word aliases (e.g.
 * bare "target") are ignored; company-specific aliases ("Target Corp",
 * "Target stores") still match. An LLM ticker whose company names are all
 * absent from the headline is rejected (kills leaks like NVDA on a macro
 * headline). */
const TICKER_MAP_PATH = process.env.TICKER_MAP ?? 'ticker_map.csv';
const TICKER_ALIASES = new Map(); // ticker -> [lowercase aliases]
const ALIAS_ENTRIES = []; // { alias, ticker, isSymbol }
const AMBIGUOUS_SYMBOLS = new Set([
  'ALL', 'ON', 'A', 'C', 'F', 'T', 'V', 'M', 'K', 'X', 'D', 'O', 'SO', 'ET', 'IT',
  'GO', 'NOW', 'LOW', 'KEY', 'SEE', 'TWO', 'ONE', 'ANY', 'BIG', 'ARE', 'CAN', 'FOR',
  'OUT', 'NEW', 'TOP', 'RUN', 'PLAY', 'LOVE', 'REAL', 'OPEN', 'LIFE', 'SAVE', 'FREE',
  'FAST', 'BEST', 'GOOD', 'GROW', 'HOPE', 'WORK', 'HOME', 'SHOP', 'CASH', 'BANK',
  'TECH', 'COST', 'TARGET', 'CARE', 'WELL', 'LIVE', 'TRUE', 'MORE', 'MOST', 'OVER',
  'JD', 'SNAP', 'LNG',
]);
/* Aliases that are also ordinary English words are matched case-sensitively
 * (capitalized), so "investment strategy" does not hit MSTR's "Strategy". */
const COMMON_WORD_ALIASES = new Set([
  'strategy', 'cipher', 'musk', 'target', 'snap', 'lng', 'jd', 'nyt',
  'gap', 'shell', 'chase', 'ford', 'buffet', 'galaxy',
]);

function addTickerAlias(ticker, alias) {
  const a = alias.trim();
  if (!a) return;
  const lower = a.toLowerCase();
  if (EVIDENCE_BLOCKLIST.has(lower)) return; // generic word: never map alone
  const isSymbol = a === ticker && /^[A-Z0-9.-]+$/.test(a);
  // A bare ticker symbol is only safe when it is not a common word/short.
  if (isSymbol && (a.length < 2 || AMBIGUOUS_SYMBOLS.has(a))) return;
  const list = TICKER_ALIASES.get(ticker) ?? [];
  if (!list.some((x) => x.toLowerCase() === lower)) list.push(a);
  TICKER_ALIASES.set(ticker, list);
  ALIAS_ENTRIES.push({ alias: a, ticker, isSymbol });
}

try {
  const mapRows = parseCsv(readFileSync(TICKER_MAP_PATH, 'utf8').replace(/^\uFEFF/, ''));
  for (const row of mapRows.slice(1)) {
    const ticker = (row[0] ?? '').trim().toUpperCase();
    if (!ticker || ticker === 'TICKER') continue;
    addTickerAlias(ticker, ticker); // the symbol itself
    const company = (row[1] ?? '').trim();
    if (company) addTickerAlias(ticker, company);
    for (const a of (row[2] ?? '').split('|')) addTickerAlias(ticker, a);
  }
  console.log(`[info] ticker map: ${TICKER_MAP_PATH} (${TICKER_ALIASES.size} tickers)`);
} catch {
  console.log(`[info] ticker map: ${TICKER_MAP_PATH} not found — using LLM only`);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* Underscores in the dump replace punctuation ("Nvidia_" = "Nvidia's"); treat
 * them as separators. Alphanumeric lookarounds + optional possessive 's make
 * "Nvidias", "Dells", "Alphabet_" all match their company alias. */
const normalizeForMatch = (s) => s.replace(/_/g, ' ').replace(/['’]/g, '');

function aliasRegex(alias, isSymbol) {
  const a = normalizeForMatch(alias);
  const caseSensitive = isSymbol || COMMON_WORD_ALIASES.has(alias.toLowerCase());
  return new RegExp(
    `(?<![A-Za-z0-9])${escapeRe(a)}s?(?![A-Za-z0-9])`,
    caseSensitive ? '' : 'i',
  );
}

/** All tickers whose company alias (or uppercase symbol) appears in headline. */
function findMappedTickers(headline) {
  const h = normalizeForMatch(headline);
  const found = [];
  for (const e of ALIAS_ENTRIES) {
    const m = aliasRegex(e.alias, e.isSymbol).exec(h);
    if (!m) continue;
    // "Strategy" is also an ordinary word: only treat it as MicroStrategy at
    // the start of the headline or after "Saylor('s)".
    if (e.alias.toLowerCase() === 'strategy') {
      const before = h.slice(0, m.index);
      if (m.index !== 0 && !/saylor['’]?s?\s*$/i.test(before)) continue;
    }
    // "NYT" at the end after a colon/dash is a source attribution, not the subject.
    if (e.isSymbol && e.alias === 'NYT') {
      const before = h.slice(0, m.index);
      if (/[:—-]\s*$/.test(before) && h.slice(m.index).trim().length <= 5) continue;
    }
    found.push({ ticker: e.ticker, index: m.index });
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

/** Deterministic ticker decision: mapping fills gaps/corrects bad LLM hits,
 *  but never replaces a valid LLM ticker that is simply not in the map. */
function applyTickerMapping(headline, symbol) {
  const mapped = findMappedTickers(headline);
  const sym = symbol || '0';
  if (sym !== '0') {
    if (mapped.includes(sym)) return sym;
    const aliases = TICKER_ALIASES.get(sym);
    if (!aliases) return sym; // ticker unknown to map: trust evidence-validated LLM
    const h = normalizeForMatch(headline);
    const mentioned = aliases.some((a) => aliasRegex(a, false).test(h));
    if (mentioned) return sym;
    // Known ticker whose company names are all absent -> reject; use mapping.
    return mapped[0] ?? '0';
  }
  return mapped[0] ?? '0';
}

/**
 * Run async tasks with a concurrency cap. Failures are collected instead of
 * thrown, so one bad batch cannot abort the whole run.
 */
async function runPool(items, worker, limit) {
  const failures = [];
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const index = next++;
      try {
        await worker(items[index], index);
      } catch (err) {
        failures.push({ index, error: err });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return failures;
}

/* ------------------------------------------------------------------ */
/* TrailBase fetch (when no CSV arg)                                   */
/* ------------------------------------------------------------------ */

async function fetchFromTrailBase() {
  console.log('[info] querying TrailBase for records where baro IS NULL...');
  const queryStart = Date.now();

  // Login
  const loginResp = await fetch(`${TB_URL}/api/auth/v1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email_or_username: TB_USER, password: TB_PASS }),
  });
  if (!loginResp.ok) {
    throw new Error(`TrailBase login failed: ${loginResp.status}`);
  }
  const { auth_token } = await loginResp.json();
  console.log('[info] authenticated');

  // Query records (paginate if needed)
  // Note: TrailBase 'where' clause doesn't support NULL checks, so we fetch
  // all records and filter client-side
  const allRecords = [];
  let cursor = '';
  const LIMIT = 500; // page size
  let totalFetched = 0;

  while (true) {
    const qs = new URLSearchParams({
      limit: String(LIMIT),
    });
    if (cursor) qs.set('cursor', cursor);

    const resp = await fetch(`${TB_URL}/api/records/v1/news?${qs}`, {
      headers: { Authorization: `Bearer ${auth_token}` },
    });
    if (!resp.ok) {
      throw new Error(`TrailBase query failed: ${resp.status}`);
    }
    const data = await resp.json();
    totalFetched += data.records.length;

    // Filter client-side: only records where baro is null
    const filtered = data.records.filter((r) => r.baro === null);
    allRecords.push(...filtered);
    console.log(
      `[info] fetched ${data.records.length} records, ${filtered.length} with baro=null (total: ${allRecords.length}/${totalFetched})`,
    );

    cursor = data.cursor;
    if (!cursor || data.records.length === 0) break;
  }

  const queryTime = ((Date.now() - queryStart) / 1000).toFixed(1);
  console.log(
    `[info] total ${allRecords.length} records with baro IS NULL (fetched ${totalFetched}, ${queryTime}s)`,
  );
  return { records: allRecords, queryTime, totalFetched };
}

async function saveRecordsToCsv(records, path) {
  const lines = ['idns,news'];
  for (const r of records) {
    // Escape quotes and wrap in quotes if contains comma or quote
    const news = r.news.replace(/"/g, '""');
    const needsQuotes = news.includes(',') || news.includes('"');
    lines.push(`${r.idns},${needsQuotes ? `"${news}"` : news}`);
  }
  writeFileSync(path, lines.join('\n') + '\n', 'utf8');
  console.log(`[ok] saved ${records.length} records to ${path}`);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

let csvText;
let apiStats = null;

if (CSV_PATH) {
  // Mode 1: process given CSV file
  console.log(`[info] processing ${CSV_PATH}`);
  csvText = readFileSync(CSV_PATH, 'utf8').replace(/^﻿/, '');
} else {
  // Mode 2: query TrailBase, save dump, then process
  const { records, queryTime } = await fetchFromTrailBase();
  await saveRecordsToCsv(records, DUMP_CSV);
  csvText = readFileSync(DUMP_CSV, 'utf8');
  apiStats = { count: records.length, queryTime };
}
/* The dump may be comma- or tab-separated; detect from the first line. */
const firstLine = csvText.split('\n')[0] ?? '';
const DELIM =
  (firstLine.match(/\t/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? '\t' : ',';
const rows = parseCsv(csvText, DELIM);
const header = rows[0] ?? [];
const hasHeader = /idns|news|headline|title/i.test(header.join(DELIM));

/* Locate the id and headline columns. Supported layouts:
 *   idns,news                        2-column dump
 *   idns,ts,source,baro,tick,news    6-column DB dump (with or without header) */
let idCol = 0;
let newsCol = 1;
if (hasHeader) {
  const h = header.map((x) => x.trim().toLowerCase());
  const i = h.findIndex((x) => x === 'idns' || x === 'id' || x === 'news_id');
  const n = h.findIndex((x) => /news|headline|title/.test(x));
  if (i >= 0) idCol = i;
  if (n >= 0) newsCol = n;
} else if (/^\d{4}-\d{2}-\d{2}/.test((rows[0]?.[1] ?? '').trim())) {
  // Timestamped DB dump without header: id first, headline last.
  newsCol = Math.max(0, (rows[0]?.length ?? 2) - 1);
}
const idOf = (r) => (r[idCol] ?? '').trim();
const newsOf = (r) => (r[newsCol] ?? '').trim();
const dataRows = hasHeader ? rows.slice(1) : rows;

console.log(
  `[info] LLM: ${API_URL}` +
    (REVIEW_API_URL ? ` | reviewer: ${REVIEW_API_URL}` : ' | reviewer: disabled'),
);

/* ---- progress file: enables resume after an interrupted run ---------
 * Named after the OUTPUT file (not the input), so runs that start from
 * the TrailBase query and later switch to a CSV arg share the same cache,
 * and repeated TrailBase runs don't collide with CSV-run progress. */
const PROGRESS_PATH = `${OUT_TXT}.labels.jsonl`;
/* Keyed by news id (NOT row index) and prompt version: a re-dumped CSV in
 * a different order, or labels from an older prompt, must never be reused
 * against the wrong headline. Later lines for the same id win. */
const done = new Map(); // id -> result
try {
  for (const line of readFileSync(PROGRESS_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.v !== PROMPT_VERSION || !rec.id) continue; // stale prompt version
      done.set(rec.id, rec);
    } catch {
      /* ignore a torn last line */
    }
  }
  if (done.size) console.log(`[resume] ${done.size} rows already labelled (prompt v${PROMPT_VERSION})`);
} catch {
  /* no progress file yet */
}

const pending = [];
dataRows.forEach((r, i) => {
  if (!done.has(idOf(r))) pending.push(i);
});

const startedAll = Date.now();
let batches = [];
const batchStats = [];

if (pending.length === 0) {
  console.log('[info] nothing to do — all rows already labelled');
} else {
  // Chunk the pending rows into batches of BATCH_SIZE
  for (let c = 0; c < pending.length; c += BATCH_SIZE) {
    batches.push(pending.slice(c, c + BATCH_SIZE));
  }
  console.log(
    `[info] ${pending.length} rows in ${batches.length} batch(es) of <=${BATCH_SIZE}, ` +
      `concurrency ${CONCURRENCY}` + (isSymbolsOnly ? ' [symbols-only mode]' : ''),
  );

  const appendStream = createWriteStream(PROGRESS_PATH, { flags: 'a' });
  let finished = 0;
  const batchStats = [];

  const failures = await runPool(
    batches,
    async (batch) => {
      const t0 = Date.now();
      // Build payload with clear delimiters: <n>|<headline>
      const payload = batch.map((i) => `${i + 1}|${newsOf(dataRows[i])}`).join('\n');

      /* Symbol pass runs in smaller sub-batches (per-headline attention);
       * chunks keep the GLOBAL line numbers so results merge into one map. */
      const symbolChunks = [];
      for (let c = 0; c < batch.length; c += SYMBOL_BATCH_SIZE) {
        symbolChunks.push(batch.slice(c, c + SYMBOL_BATCH_SIZE));
      }
      const symParsed = new Map();
      const mergeSym = (text) => {
        for (const [k, v] of parseBatchSymOutput(text)) symParsed.set(k, v);
      };
      const chunkPayload = (chunk) =>
        chunk.map((i) => `${i + 1}|${newsOf(dataRows[i])}`).join('\n');

      let parsed;
      let debugRaw = '';
      if (isSymbolsOnly) {
        const parts = await Promise.all(
          symbolChunks.map((chunk) => callLlm(chunkPayload(chunk), 'batch_sym')),
        );
        debugRaw = parts[0] ?? '';
        for (const p of parts) mergeSym(p);
        parsed = symParsed;
        for (const i of batch) {
          const hit = symParsed.get(i + 1);
          const rec = {
            i,
            id: idOf(dataRows[i]),
            v: PROMPT_VERSION,
            sentiment: '0',
            symbol: applyTickerMapping(
              newsOf(dataRows[i]),
              validateSymbol(newsOf(dataRows[i]), hit?.symbol, hit?.evidence),
            ),
            miss: !hit,
          };
          done.set(rec.id, rec);
          appendStream.write(`${JSON.stringify(rec)}\n`);
        }
      } else {
        // Two separate passes: sentiment and ticker extraction. One combined
        // call leaked tickers between headlines in a batch (e.g. NVDA on an
        // oil headline) and returned NULL for obvious company names.
        const [sentRaw, ...symParts] = await Promise.all([
          callLlm(payload, 'batch_sent'),
          ...symbolChunks.map((chunk) => callLlm(chunkPayload(chunk), 'batch_sym')),
        ]);
        debugRaw = sentRaw;
        for (const p of symParts) mergeSym(p);
        const sentParsed = parseSentBatchOutput(sentRaw);
        parsed = sentParsed;
        for (const i of batch) {
          const sentHit = sentParsed.get(i + 1);
          const symHit = symParsed.get(i + 1);
          const rec = {
            i,
            id: idOf(dataRows[i]),
            v: PROMPT_VERSION,
            sentiment: applySentimentGuardrails(newsOf(dataRows[i]), sentHit?.sentiment ?? '0'),
            symbol: applyTickerMapping(
              newsOf(dataRows[i]),
              validateSymbol(newsOf(dataRows[i]), symHit?.symbol, symHit?.evidence),
            ),
            miss: !sentHit,
          };
          done.set(rec.id, rec);
          appendStream.write(`${JSON.stringify(rec)}\n`);
        }
      }
      finished++;
      const secs = (Date.now() - t0) / 1000;
      const misses = batch.filter((i) => !parsed.has(i + 1)).length;
      if (misses === batch.length) {
        console.error(
          `[llm] unparseable response for all ${batch.length} rows: ${JSON.stringify(debugRaw.slice(0, 400))}`,
        );
      }
      batchStats.push({ batch: finished, rows: batch.length, time: secs, misses });
      console.log(
        `[batch ${finished}/${batches.length}] ${batch.length} rows in ${secs.toFixed(1)}s ` +
          `(${(batch.length / secs).toFixed(1)} rows/s) misses=${misses}`,
      );
    },
    CONCURRENCY,
  );

  appendStream.end();
  if (failures.length) {
    console.error(`[warn] ${failures.length} batch(es) failed:`);
    for (const f of failures.slice(0, 5)) {
      console.error(`  batch starting at row ${batches[f.index][0] + 1}: ${f.error.message}`);
    }
  }
}

/* ---- reviewer pass: second opinion on uncertain rows ------------------
 * Uncertain = the primary model skipped the row (miss/failed batch), or the
 * headline carries BOTH positive and negative signal words (mixed tone).
 * Those go to the second LLM; when it sees a clear direction (1/-1) its
 * label wins, otherwise the primary label stands. */
const reviewStats = { checked: 0, changed: 0 };
if (!isSymbolsOnly && REVIEW_API_URL) {
  const uncertain = [];
  dataRows.forEach((r, i) => {
    const id = idOf(r);
    const headline = newsOf(r);
    const rec = done.get(id);
    const mixed = hasSignal(headline, POSITIVE_SIGNAL) && hasSignal(headline, NEGATIVE_SIGNAL);
    if (!rec || rec.miss || mixed) uncertain.push(i);
  });

  if (uncertain.length === 0) {
    console.log('[review] no uncertain rows — reviewer skipped');
  } else {
    console.log(`[review] ${uncertain.length} uncertain row(s) -> ${REVIEW_API_URL}`);
    const reviewBatches = [];
    for (let c = 0; c < uncertain.length; c += REVIEW_BATCH_SIZE) {
      reviewBatches.push(uncertain.slice(c, c + REVIEW_BATCH_SIZE));
    }
    const reviewStream = createWriteStream(PROGRESS_PATH, { flags: 'a' });
    await runPool(
      reviewBatches,
      async (batch) => {
        const payload = batch.map((i, k) => `${k + 1}|${newsOf(dataRows[i])}`).join('\n');
        let text;
        try {
          text = await callReviewer(payload);
        } catch (err) {
          console.error(
            `[review] batch failed (${batch.length} rows): ${err.message} — keeping primary labels`,
          );
          return;
        }
        const parsed = parseReviewOutput(text);
        for (const [k, i] of batch.entries()) {
          const hit = parsed.get(k + 1);
          if (!hit) continue;
          reviewStats.checked++;
          const id = idOf(dataRows[i]);
          const headline = newsOf(dataRows[i]);
          const old = done.get(id);
          // Reviewer overrides only when it sees a clear direction; 0 keeps primary.
          let sentiment = hit.sentiment !== '0' ? hit.sentiment : (old?.sentiment ?? '0');
          sentiment = applySentimentGuardrails(headline, sentiment);
          if (sentiment !== (old?.sentiment ?? '0')) reviewStats.changed++;
          const rec = {
            i,
            id,
            v: PROMPT_VERSION,
            sentiment,
            symbol: old?.symbol ?? '0',
            miss: old ? old.miss : true,
            reviewed: true,
          };
          done.set(id, rec);
          reviewStream.write(`${JSON.stringify(rec)}\n`);
        }
      },
      REVIEW_CONCURRENCY,
    );
    reviewStream.end();
    console.log(`[review] checked ${reviewStats.checked} row(s), relabeled ${reviewStats.changed}`);
  }
}

// Build aligned outputs (CSV order) from the collected results
const results = dataRows.map((r, i) => {
  const rec = done.get(idOf(r));
  const headline = newsOf(r);
  return {
    id: idOf(r),
    // Re-apply guardrails so cached results from older runs are also fixed.
    sentiment: isSymbolsOnly
      ? '0'
      : applySentimentGuardrails(headline, rec?.sentiment ?? '0'),
    // Mapping applied here too so cached results get the deterministic fix.
    symbol: applyTickerMapping(headline, rec?.symbol ?? '0'),
  };
});

if (isSymbolsOnly) {
  /* ---- symbols-only output ------------------------------------------- */
  const txtLines = [];
  const sqlLines = [];
  for (const res of results) {
    txtLines.push(`${res.id}\t${res.symbol}`);
    if (res.symbol !== '0') {
      sqlLines.push(`UPDATE newsdepot SET tick = '${res.symbol}' WHERE idns = '${res.id}';`);
    }
  }

  writeFileSync(OUT_SYMS_TXT, txtLines.join('\n') + '\n', 'utf8');
  writeFileSync(OUT_SYMS_SQL, sqlLines.join('\n') + '\n', 'utf8');

  /* ---- stats report -------------------------------------------------- */
  const totalSecs = (Date.now() - startedAll) / 1000;
  const withSymbol = results.filter((r) => r.symbol !== '0').length;
  const misses = [...done.values()].filter((r) => r.miss).length;

  console.log('\n' + '='.repeat(70));
  console.log('SYMBOL-ONLY STATS REPORT');
  console.log('='.repeat(70));
  console.log(`  Total rows:        ${results.length}`);
  console.log(`  With ticker:       ${withSymbol} (${((withSymbol / results.length) * 100).toFixed(1)}%)`);
  console.log(`  Without ticker:    ${results.length - withSymbol}`);
  console.log(`  Model misses:      ${misses}`);
  console.log(`  Total time:        ${totalSecs.toFixed(1)}s`);
  console.log(`  Throughput:        ${(results.length / Math.max(totalSecs, 0.001)).toFixed(1)} rows/s`);

  if (batchStats.length > 0) {
    console.log(`\nBatch breakdown:`);
    console.log(`  Batch  Rows  Time(s)  Rows/s  Misses`);
    console.log(`  ${'-'.repeat(45)}`);
    for (const s of batchStats) {
      console.log(
        `  ${String(s.batch).padEnd(7)} ${String(s.rows).padEnd(6)} ${s.time.toFixed(1).padEnd(8)} ${(s.rows / s.time).toFixed(1).padEnd(7)} ${s.misses}`,
      );
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log(`[ok] wrote ${OUT_SYMS_TXT} and ${OUT_SYMS_SQL} (${results.length} rows, ${withSymbol} with tickers)`);
  console.log('='.repeat(70));
} else {
  /* ---- sentiment output (original) ----------------------------------- */
  const txtLines = [];
  const sqlLines = [];
  for (const res of results) {
    txtLines.push(`${res.id} ${res.sentiment} ${res.symbol}`);
    if (res.symbol !== '0') {
      sqlLines.push(
        `UPDATE newsdepot SET ${SENTIMENT_COL} = '${res.sentiment}', tick = '${res.symbol}' WHERE idns = '${res.id}';`,
      );
    } else {
      sqlLines.push(
        `UPDATE newsdepot SET ${SENTIMENT_COL} = '${res.sentiment}' WHERE idns = '${res.id}';`,
      );
    }
  }

  writeFileSync(OUT_TXT, txtLines.join('\n') + '\n', 'utf8');
  writeFileSync(OUT_SQL, sqlLines.join('\n') + '\n', 'utf8');

  /* ---- performance + result report ------------------------------------ */
  const totalSecs = (Date.now() - startedAll) / 1000;
  const sentimentCount = { '1': 0, '0': 0, '-1': 0 };
  const withSymbol = results.filter((r) => r.symbol !== '0').length;
  const misses = [...done.values()].filter((r) => r.miss).length;
  for (const r of results) sentimentCount[r.sentiment]++;

  console.log('\n' + '='.repeat(70));
  console.log('STATS REPORT');
  console.log('='.repeat(70));

  if (apiStats) {
    console.log(`API QUERY:`);
    console.log(`  Records retrieved: ${apiStats.count}`);
    console.log(`  Query time: ${apiStats.queryTime}s`);
    console.log(`  Throughput: ${(apiStats.count / parseFloat(apiStats.queryTime)).toFixed(1)} rows/s`);
  }

  console.log(`\nLLM PROCESSING:`);
  console.log(`  Total batches: ${batches.length}`);
  console.log(`  Total rows: ${results.length}`);
  console.log(`  Total time: ${totalSecs.toFixed(1)}s`);
  console.log(`  Overall throughput: ${(results.length / Math.max(totalSecs, 0.001)).toFixed(1)} rows/s`);

  if (batchStats.length > 0) {
    console.log(`\nBatch breakdown:`);
    console.log(`  Batch  Rows  Time(s)  Rows/s  Misses`);
    console.log(`  ${'-'.repeat(45)}`);
    for (const s of batchStats) {
      console.log(
        `  ${String(s.batch).padEnd(7)} ${String(s.rows).padEnd(6)} ${s.time.toFixed(1).padEnd(8)} ${(s.rows / s.time).toFixed(1).padEnd(7)} ${s.misses}`,
      );
    }
    const avgTime = batchStats.reduce((sum, s) => sum + s.time, 0) / batchStats.length;
    const avgRows = batchStats.reduce((sum, s) => sum + s.rows, 0) / batchStats.length;
    console.log(`  ${'-'.repeat(45)}`);
    console.log(
      `  Avg     ${avgRows.toFixed(0).padEnd(6)} ${avgTime.toFixed(1).padEnd(8)} ${(avgRows / avgTime).toFixed(1).padEnd(7)} ${misses}`,
    );
  }

  console.log(`\nSENTIMENT RESULTS:`);
  console.log(`  Positive (1):  ${sentimentCount['1']} (${((sentimentCount['1'] / results.length) * 100).toFixed(1)}%)`);
  console.log(`  Neutral (0):   ${sentimentCount['0']} (${((sentimentCount['0'] / results.length) * 100).toFixed(1)}%)`);
  console.log(`  Negative (-1): ${sentimentCount['-1']} (${((sentimentCount['-1'] / results.length) * 100).toFixed(1)}%)`);
  console.log(`  With ticker:   ${withSymbol} (${((withSymbol / results.length) * 100).toFixed(1)}%)`);
  console.log(`  Model misses:  ${misses}`);
  if (REVIEW_API_URL) {
    console.log(`  Reviewer:      ${reviewStats.checked} checked, ${reviewStats.changed} relabeled`);
  }

  console.log('\n' + '='.repeat(70));
  console.log(`[ok] wrote ${OUT_TXT} and ${OUT_SQL} (${results.length} rows)`);
  console.log('='.repeat(70));
}
