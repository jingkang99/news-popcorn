/**
 * schdl_llm.mjs — hourly scheduler for the LLM news pipeline.
 *
 * Runs, at every hour at 20 minutes past (HH:20 local time):
 *   1. bash exportnews.sh       (export unprocessed headlines -> _newsdumpt.csv)
 *   2. node analyzehl.mjs       (headline -> LLM sentiment + ticker)
 *   3. bash import_sql.sh       (import _newsupdat.sql into SQLite)
 *
 * Usage:
 *   node schdl_llm.mjs            # run immediately, then hourly at :20
 *   node schdl_llm.mjs --once     # run once immediately, then exit (no timer)
 *
 * Keep it alive with e.g.:
 *   nohup node schdl_llm.mjs >> scheduler.log 2>&1 &
 */
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

/* ---- configuration (override via env if needed) ---------------------- */
const SQLDB = process.env.SQLDB ?? '/opt/trailbase/traildepot/data/main.db';
const MINUTE = Number(process.env.RUN_MINUTE ?? 20); // run at HH:20

const args = process.argv.slice(2);
const once = args.includes('--once');

/* ---- helpers ---------------------------------------------------------- */

// Local date/time with timezone abbreviation, e.g. "2026-12-23 11:44:32 PST".
const ts = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} ${get('timeZoneName')}`;
};
const log = (msg) => console.log(`[${ts()}] ${msg}`);

/** Run a command, inheriting stdio. Resolves on exit code 0, rejects otherwise. */
function run(cmd, cmdArgs, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, {
      cwd: ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      ...opts,
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with code ${code}`));
    });
  });
}

/** One pipeline pass: export headlines, LLM analysis, then SQL import. */
let running = false; // guard against overlapping runs
async function pipelineOnce() {
  if (running) {
    log('[skip] previous run still in progress — skipping this tick');
    return;
  }
  running = true;
  const t0 = Date.now();
  log('=== pipeline start ===');
  try {
    // Step 1: export unprocessed headlines
    log('[1/3] bash exportnews.sh');
    await run('bash', ['exportnews.sh']);

    // Step 2: sentiment + ticker analysis (LLM)
    log('[2/3] node analyzehl.mjs');
    await run(process.execPath, ['analyzehl.mjs']);

    // Step 3: import results into SQLite
    log('[3/3] bash import_sql.sh');
    await run('bash', ['import_sql.sh']);

    log(`=== pipeline OK in ${((Date.now() - t0) / 1000).toFixed(1)}s ===`);
  } catch (err) {
    log(`[ERROR] pipeline failed: ${err.message}`);
  } finally {
    running = false;
  }
}

/** Milliseconds until the next occurrence of HH:MINUTE local time. */
function msUntilNextRun() {
  const now = new Date();
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setMinutes(MINUTE);
  if (next <= now) next.setHours(next.getHours() + 1);
  return next - now;
}

/* ---- main -------------------------------------------------------------- */

log(`scheduler started (pid ${process.pid}) — will run at minute :${String(MINUTE).padStart(2, '0')} of every hour`);
log(`  SQLDB: ${SQLDB}`);

// Run immediately at startup, then continue with the hourly loop.
log('startup run...');
await pipelineOnce();

if (once) {
  log('--once: exiting after single run');
  process.exit(0);
}

// Self-rescheduling loop: sleep until the next HH:20, run, repeat.
// (Recomputing the wait each cycle handles DST changes and clock drift.)
async function loop() {
  for (;;) {
    const wait = msUntilNextRun();
    log(`next run in ${(wait / 60000).toFixed(1)} min`);
    await new Promise((r) => setTimeout(r, wait));
    await pipelineOnce();
  }
}
loop();
