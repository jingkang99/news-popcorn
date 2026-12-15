/**
 * scheduler.mjs — hourly scheduler for the news sentiment pipeline.
 *
 * Runs, at every hour at 15 minutes past (HH:15 local time):
 *   1. node --env-file=env sentiment.mjs        (headline -> LLM sentiment)
 *   2. sqlite3 $SQLDB < _newsupdat.sql          (import results into DB)
 *
 * Usage:
 *   node scheduler.mjs            # run forever, hourly at :15
 *   node scheduler.mjs --now      # run once immediately, then hourly at :15
 *   node scheduler.mjs --once     # run once immediately, then exit (no timer)
 *
 * Keep it alive with e.g.:
 *   nohup node scheduler.mjs >> scheduler.log 2>&1 &
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

/* ---- configuration (override via env if needed) ---------------------- */
const SQLDB = process.env.SQLDB ?? '/opt/trailbase/traildepot/data/main.db';
const SQLFL = process.env.SQLFL ?? join(ROOT, '_newsupdat.sql');
const MINUTE = Number(process.env.RUN_MINUTE ?? 15); // run at HH:15

const args = process.argv.slice(2);
const runNow = args.includes('--now') || args.includes('--once');
const once = args.includes('--once');

/* ---- helpers ---------------------------------------------------------- */

const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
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

/** One pipeline pass: sentiment analysis, then SQL import. */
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
    // Step 1: sentiment analysis (LLM)
    log('[1/2] node --env-file=env sentiment.mjs');
    await run(process.execPath, ['--env-file=env', 'sentiment.mjs']);

    // Step 2: import results into SQLite via external sqlite3 command
    if (!existsSync(SQLFL)) {
      throw new Error(`SQL file not found: ${SQLFL} (did sentiment.mjs succeed?)`);
    }
    const sql = readFileSync(SQLFL, 'utf8');
    log(`[2/2] sqlite3 ${SQLDB} < ${SQLFL} (${sql.split('\n').filter(Boolean).length} statements)`);
    await new Promise((resolve, reject) => {
      const child = spawn('sqlite3', [SQLDB], { cwd: ROOT, stdio: ['pipe', 'inherit', 'inherit'] });
      child.on('error', reject); // e.g. sqlite3 not installed / not on PATH
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`sqlite3 exited with code ${code}`));
      });
      child.stdin.end(sql); // equivalent of shell redirect: sqlite3 db < file
    });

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
log(`  SQLFL: ${SQLFL}`);

if (runNow) await pipelineOnce();

if (once) {
  log('--once: exiting after single run');
  process.exit(0);
}

// Self-rescheduling loop: sleep until the next HH:15, run, repeat.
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