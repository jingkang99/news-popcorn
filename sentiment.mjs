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

function parseCsv(text) {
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
    } else if (c === ',') {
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

/** Batch size: ~220 headlines ≈ 7k input tokens — trivially inside the
 *  1M context, while cutting request count ~220x vs one-per-headline. */
const BATCH_SIZE = Number(process.env.BATCH_SIZE ?? 220);
/** Concurrent in-flight requests (llama.cpp serializes prefill; >4 hurts). */
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 3);

const SYSTEM_PROMPT_SINGLE = [
  'You are a financial-news sentiment labeler.',
  'Classify the sentiment of the single headline the user sends.',
  'Output exactly one line: <sentiment> <symbol>',
  '  sentiment: 1 = positive, 0 = neutral, -1 = negative',
  '  symbol: the single most relevant stock ticker mentioned in the',
  '    headline (uppercase letters, e.g. BMY); use 0 if none.',
  '    Stock tickers only — never currency codes (USD, NZD, EUR, JPY)',
  '    or index names (S&P 500, Nikkei); if only those appear, use 0.',
  '',
  'CRITICAL RULE — stock-specific negative signals:',
  'Any headline containing these words about stocks/prices is ALWAYS -1:',
  '  tumbles, sinks, plunges, falls, drops, crashes, slumps, slides,',
  '  collapses, crushed, nosedives, slumps, dips, retreats, loses,',
  '  selloff, sell-off, declines, falls, drops, falls, sinks.',
  'Example: "GameStop Stock Tumbles" -> -1 (tumbles = negative)',
  'Example: "Nvidia stock sinks 5%" -> -1 (sinks = negative)',
  '',
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  '  "Stock trending after hours: what\'s going on" -> 0',
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  '  "Official emails central bank urging lower rates" -> 0',
  '  "GameStop Stock Tumbles After the Close" -> -1',
  '  "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  '  "Nvidia Shares Fall as Jensen Huang Faces Scrutiny" -> -1',
  '  "How the Fed just crushed the stock market" -> -1',
  '  "Stock rises on strong earnings beat" -> 1',
  '  "Market flat ahead of Fed decision" -> 0',
  '',
  'Negative news includes: stock declines, political criticism, slams/threats,',
  'economic contraction, rate hikes framed as bad news, market warnings,',
  'regulatory scrutiny, losses, selloffs.',
  'Positive news includes: wins, gains, growth, expansions, rallies, upgrades.',
  'Everything else (factual updates, plain announcements) is 0.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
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
  'Output exactly one line per input line, in the same order:',
  '<n><TAB><sentiment><TAB><symbol>',
  '  sentiment: 1 = positive, 0 = neutral, -1 = negative',
  '  symbol: the single most relevant stock ticker in that headline',
  '    (uppercase letters, e.g. BMY); use 0 if none.',
  '    Stock tickers only — never currency codes (USD, NZD, EUR, JPY)',
  '    or index names (S&P 500, Nikkei); if only those appear, use 0.',
  '',
  'CRITICAL RULE — stock-specific negative signals:',
  'Any headline containing these words about stocks/prices is ALWAYS -1:',
  '  tumbles, sinks, plunges, falls, drops, crashes, slumps, slides,',
  '  collapses, crushed, nosedives, dips, retreats, loses,',
  '  selloff, sell-off, declines.',
  'Example: "GameStop Stock Tumbles After the Close" -> -1 (tumbles = negative)',
  'Example: "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  'Example: "Nvidia Shares Fall as Jensen Huang Faces Scrutiny" -> -1',
  'Example: "How the Fed just crushed the stock market" -> -1',
  '',
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  "  \"Stock trending after hours: what's going on\" -> 0",
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  '  "Official emails central bank urging lower rates" -> 0',
  '  "GameStop Stock Tumbles After the Close" -> -1',
  '  "Nvidia stock sinks 5% as chips neoclouds take a hit" -> -1',
  '  "Nvidia Shares Fall as Jensen Huang Faces Scrutiny" -> -1',
  '  "How the Fed just crushed the stock market" -> -1',
  '  "Stock rises on strong earnings beat" -> 1',
  '  "Market flat ahead of Fed decision" -> 0',
  '',
  'Negative news includes: stock declines, political criticism, slams/threats,',
  'economic contraction, rate hikes framed as bad news, market warnings,',
  'regulatory scrutiny, losses, selloffs.',
  'Positive news includes: wins, gains, growth, expansions, rallies, upgrades.',
  'Everything else (factual updates, plain announcements) is 0.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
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
].join('\n');

const SYSTEM_PROMPT_BATCH_SYMS = [
  'You are a stock-ticker extractor for financial news.',
  'The user sends numbered headlines, one per line: <n>|<headline>.',
  'Output exactly one line per input line, in the same order:',
  '  <n><TAB><symbol>',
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
  '  - Classify EACH headline independently.',
  '',
  'Output NOTHING else: no markdown, no explanations, no extra lines.',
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
  const batch = mode === 'batch' || mode === 'batch_sym';
  const res = await fetch(`${API_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      // Low temperature for consistent, deterministic sentiment labels.
      // Sentiment classification is a precision task, not a creative one.
      temperature: 0.1,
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
  const raw = data.choices?.[0]?.message?.content;
  if (!raw) throw new Error('empty completion');
  const parsed = JSON.parse(raw);
  return (batch ? parsed.results : parsed.line) ?? '';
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

/* ---- symbol-only parsers --------------------------------------------- */

/** Parse a single-symbol result line: just "<symbol>". */
function parseSymLine(line) {
  const s = line.trim().toUpperCase();
  return /^[A-Z0-9.]{1,6}$/.test(s) ? s : '0';
}

/** Parse a batch symbol result line: "<n><TAB><symbol>". */
function parseSymResultLine(line) {
  const parts = line.trim().split(/[\t ]+/);
  if (parts.length < 2) return null;
  const n = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(n)) return null;
  const symbol = parts[1].toUpperCase();
  return {
    n,
    symbol: /^[A-Z0-9.]{1,6}$/.test(symbol) ? symbol : '0',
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
const rows = parseCsv(csvText);
const header = rows[0] ?? [];
const hasHeader = /idns|news/i.test(header.join(','));
const dataRows = hasHeader ? rows.slice(1) : rows;

/* ---- progress file: enables resume after an interrupted run ---------
 * Named after the OUTPUT file (not the input), so runs that start from
 * the TrailBase query and later switch to a CSV arg share the same cache,
 * and repeated TrailBase runs don't collide with CSV-run progress. */
const PROGRESS_PATH = `${OUT_TXT}.labels.jsonl`;
const done = new Map(); // row index -> result
try {
  for (const line of readFileSync(PROGRESS_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      done.set(rec.i, rec);
    } catch {
      /* ignore a torn last line */
    }
  }
  if (done.size) console.log(`[resume] ${done.size} rows already labelled`);
} catch {
  /* no progress file yet */
}

const pending = [];
dataRows.forEach((r, i) => {
  if (!done.has(i)) pending.push(i);
});

const startedAll = Date.now();
let batches = [];
const batchStats = [];

const llmMode = isSymbolsOnly
  ? (batches.length > 0 ? 'batch_sym' : 'single_sym')
  : 'batch';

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
      // Use pipe separator to reduce cross-item priming vs. tab alone.
      const payload = batch
        .map((i) => `${i + 1}|${(dataRows[i][1] ?? '').trim()}`)
        .join('\n');
      const raw = await callLlm(payload, isSymbolsOnly ? 'batch_sym' : 'batch');

      if (isSymbolsOnly) {
        const parsed = parseBatchSymOutput(raw);
        for (const i of batch) {
          const hit = parsed.get(i + 1);
          const rec = {
            i,
            id: (dataRows[i][0] ?? '').trim(),
            sentiment: '0',
            symbol: hit?.symbol ?? '0',
            miss: !hit,
          };
          done.set(i, rec);
          appendStream.write(`${JSON.stringify(rec)}\n`);
        }
      } else {
        const parsed = parseBatchOutput(raw);
        for (const i of batch) {
          const hit = parsed.get(i + 1);
          const rec = {
            i,
            id: (dataRows[i][0] ?? '').trim(),
            sentiment: hit?.sentiment ?? '0',
            symbol: hit?.symbol ?? '0',
            miss: !hit,
          };
          done.set(i, rec);
          appendStream.write(`${JSON.stringify(rec)}\n`);
        }
      }
      finished++;
      const secs = (Date.now() - t0) / 1000;
      const misses = batch.filter((i) => !parsed.has(i + 1)).length;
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

// Build aligned outputs (CSV order) from the collected results
const results = dataRows.map((r, i) => {
  const rec = done.get(i);
  return {
    id: (r[0] ?? '').trim(),
    sentiment: rec?.sentiment ?? '0',
    symbol: rec?.symbol ?? '0',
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

  console.log('\n' + '='.repeat(70));
  console.log(`[ok] wrote ${OUT_TXT} and ${OUT_SQL} (${results.length} rows)`);
  console.log('='.repeat(70));
}
