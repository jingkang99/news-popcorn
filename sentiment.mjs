/**
 * sentiment_llm.mjs — batch sentiment + ticker tagging for dump_news.csv
 * via a llama.cpp OpenAI-compatible endpoint.
 *
 * Usage:
 *   node sentiment_llm.mjs [csv-file]            # default: dump_news.csv
 *   node sentiment_llm.mjs --help
 *   LLAMA_API_URL=... LLAMA_API_KEY=... node sentiment_llm.mjs other.csv
 *
 * Request design:
 *   - ONE request PER headline. Isolated context matches how the prompt
 *     behaves when asked directly in a chat GUI (batching can shift
 *     scores via cross-item priming). The 1M context window means a
 *     single headline never threatens the limit; requests are staggered
 *     to avoid hammering the server's prefill queue.
 *   - Each request sends only the trimmed headline text (CSV quotes and
 *     header stripped) — minimal traffic per call.
 *   - The model must reply with exactly one line, nothing else
 *     (enforced via response_format json_schema), so there is no
 *     chit-chat to pay for.
 *
 * Outputs:
 *   sentiment.txt  — `news_id sentiment symbol` (one SPACE between columns)
 *   newsdepot.sql  — INSERT OR IGNORE INTO newsdepot (idns, baro, keys) ...
 */
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';

const API_URL = (process.env.LLAMA_API_URL ?? 'http://158.101.23.9:8007').replace(/\/+$/, '');
const API_KEY = process.env.LLAMA_API_KEY ?? 'Dev00p12345678';
const args = process.argv.slice(2);
if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(`Usage: node sentiment_llm.mjs [csv-file]

  csv-file   input CSV with "idns","news" columns (default: dump_news.csv)
  -h,--help  show this help

Env: LLAMA_API_URL (default http://158.101.23.9:8007),
     LLAMA_API_KEY (default Dev00p12345678)`);
  process.exit(0);
}
if (args[0].startsWith('-')) {
  console.error(`[error] unknown option: ${args[0]} (try --help)`);
  process.exit(1);
}
const CSV_PATH = args[0];
const OUT_TXT = 'sentiment.txt';
const OUT_SQL = 'newsdepot.sql';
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
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  '  "Stock trending after hours: what\'s going on" -> 0',
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  '  "Official emails central bank urging lower rates" -> 0',
  'Negative news includes: political criticism, slams/threats, economic',
  'contraction, rate hikes framed as bad news, market warnings.',
  'Positive news includes: wins, gains, growth, expansions, rallies.',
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
  'The user sends numbered headlines, one per line: <n><TAB><headline>.',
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
  'Calibration examples (headline -> sentiment):',
  '  "Company wins contracts, expands operations" -> 1',
  "  \"Stock trending after hours: what's going on\" -> 0",
  '  "Lawmaker slams official over threats; criticism" -> -1',
  '  "Central bank poised to raise rates as economy shrinks" -> -1',
  '  "Warning sign flashed for the market after rare pattern" -> -1',
  '  "Official emails central bank urging lower rates" -> 0',
  'Negative news includes: political criticism, slams/threats, economic',
  'contraction, rate hikes framed as bad news, market warnings.',
  'Positive news includes: wins, gains, growth, expansions, rallies.',
  'Everything else (factual updates, plain announcements) is 0.',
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
 *  - 'single': one headline in, one "<sentiment> <symbol>" line out
 *  - 'batch' : numbered headlines in, numbered result lines out
 */
async function llmOnce(userContent, mode) {
  const batch = mode === 'batch';
  const res = await fetch(`${API_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      // Slight sampling matches how a human judges in a chat GUI;
      // 0 would be fully deterministic but overly literal on borderline
      // headlines.
      temperature: 0.2,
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
        { role: 'system', content: batch ? SYSTEM_PROMPT_BATCH : SYSTEM_PROMPT_SINGLE },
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
/* Main                                                                */
/* ------------------------------------------------------------------ */

const csvText = readFileSync(CSV_PATH, 'utf8').replace(/^﻿/, '');
const rows = parseCsv(csvText);
const header = rows[0] ?? [];
const hasHeader = /idns|news/i.test(header.join(','));
const dataRows = hasHeader ? rows.slice(1) : rows;

/* ---- progress file: enables resume after an interrupted run --------- */
const PROGRESS_PATH = `${CSV_PATH}.labels.jsonl`;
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

if (pending.length === 0) {
  console.log('[info] nothing to do — all rows already labelled');
} else {
  // Chunk the pending rows into batches of BATCH_SIZE
  for (let c = 0; c < pending.length; c += BATCH_SIZE) {
    batches.push(pending.slice(c, c + BATCH_SIZE));
  }
  console.log(
    `[info] ${pending.length} rows in ${batches.length} batch(es) of <=${BATCH_SIZE}, ` +
      `concurrency ${CONCURRENCY}`,
  );

  const appendStream = createWriteStream(PROGRESS_PATH, { flags: 'a' });
  let finished = 0;

  const failures = await runPool(
    batches,
    async (batch) => {
      const t0 = Date.now();
      // Trimmed payload: "<n><TAB><headline>" — quotes/header stripped.
      const payload = batch
        .map((i) => `${i + 1}\t${(dataRows[i][1] ?? '').trim()}`)
        .join('\n');
      const raw = await callLlm(payload, 'batch');
      const parsed = parseBatchOutput(raw);

      for (const i of batch) {
        const hit = parsed.get(i + 1);
        const rec = {
          i,
          id: (dataRows[i][0] ?? '').trim(),
          sentiment: hit?.sentiment ?? '0',
          symbol: hit?.symbol ?? '0',
          // flag rows the model skipped so they are visible in the report
          miss: !hit,
        };
        done.set(i, rec);
        appendStream.write(`${JSON.stringify(rec)}\n`);
      }
      finished++;
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(
        `[batch ${finished}/${batches.length}] ${batch.length} rows in ${secs}s ` +
          `(${(batch.length / secs).toFixed(1)} rows/s) misses=${batch.filter((i) => !parsed.has(i + 1)).length}`,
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

const txtLines = [];
const sqlLines = [];
for (const res of results) {
  txtLines.push(`${res.id} ${res.sentiment} ${res.symbol}`);
  sqlLines.push(
    `INSERT OR IGNORE INTO newsdepot (idns, baro, keys) VALUES ('${res.id}', '${res.sentiment}', '${res.symbol}');`,
  );
}

writeFileSync(OUT_TXT, txtLines.join('\n') + '\n', 'utf8');
writeFileSync(OUT_SQL, sqlLines.join('\n') + '\n', 'utf8');

/* ---- performance + result report ------------------------------------ */
const totalSecs = (Date.now() - startedAll) / 1000;
const sentimentCount = { '1': 0, '0': 0, '-1': 0 };
const withSymbol = results.filter((r) => r.symbol !== '0').length;
const misses = [...done.values()].filter((r) => r.miss).length;
for (const r of results) sentimentCount[r.sentiment]++;

console.log(`[ok] wrote ${OUT_TXT} and ${OUT_SQL} (${results.length} rows)`);
console.log(`[perf] total ${totalSecs.toFixed(1)}s — ${(results.length / Math.max(totalSecs, 0.001)).toFixed(1)} rows/s`);
console.log(
  `[result] positive=${sentimentCount['1']} neutral=${sentimentCount['0']} ` +
    `negative=${sentimentCount['-1']} | with ticker=${withSymbol} ` +
    `(${((withSymbol / results.length) * 100).toFixed(1)}%) | model misses=${misses}`,
);
