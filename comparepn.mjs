/**
 * compare_sentiment.mjs — compare sentiment values between two CSV files.
 *
 *   File 1: _news_cols.csv      columns: idns, baro (2nd = sentiment), news
 *   File 2: news_sentiment.csv  columns: "news id", sentiment (Gemini result)
 *
 * For every row in file 1, look up the same id in file 2 and compare the
 * sentiment values. Rows where they differ (or the id is missing from
 * file 2) are printed and saved to _sentiment_diff.csv with columns:
 *
 *   id, sentiment_from_1st_file, sentiment_from_2nd_file, news
 *
 * Usage:
 *   node compare_sentiment.mjs [file1] [file2] [outfile]
 *   defaults: _news_cols.csv news_sentiment.csv _sentiment_diff.csv
 */
import { readFileSync, writeFileSync } from 'node:fs';

const FILE1 = process.argv[2] ?? '_news_cols.csv';
const FILE2 = process.argv[3] ?? 'news_sentiment.csv';
const OUT = process.argv[4] ?? '_sentiment_diff.csv';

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

function readCsv(path) {
  return parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const rows1 = readCsv(FILE1);
const rows2 = readCsv(FILE2);

// Skip header rows if present
const h1 = rows1[0] ?? [];
const hasHeader1 = /idns/i.test(h1.join(','));
const data1 = hasHeader1 ? rows1.slice(1) : rows1;

const h2 = rows2[0] ?? [];
const hasHeader2 = /news\s*id|sentiment/i.test(h2.join(','));
const data2 = hasHeader2 ? rows2.slice(1) : rows2;

// Build lookup: id -> sentiment from file 2
const byId = new Map();
for (const r of data2) {
  const id = (r[0] ?? '').trim();
  const sentiment = (r[1] ?? '').trim();
  if (id) byId.set(id, sentiment);
}

// Compare
const diffs = [];
let matched = 0;
let missing = 0;
for (const r of data1) {
  const id = (r[0] ?? '').trim();
  const s1 = (r[1] ?? '').trim(); // baro = sentiment in file 1
  const news = (r[2] ?? '').trim();
  if (!id) continue;

  if (!byId.has(id)) {
    missing++;
    diffs.push({ id, s1, s2: '(missing)', news });
    continue;
  }
  const s2 = byId.get(id);
  matched++;
  if (s1 !== s2) {
    diffs.push({ id, s1, s2, news });
  }
}

// Print summary + differences
console.log(`[info] file1: ${FILE1} — ${data1.length} rows`);
console.log(`[info] file2: ${FILE2} — ${data2.length} rows (${byId.size} unique ids)`);
console.log(`[info] matched ids: ${matched}, missing in file2: ${missing}`);
console.log(`[info] differences found: ${diffs.length}`);

if (diffs.length > 0) {
  console.log('\nid,sentiment_from_1st_file,sentiment_from_2nd_file,news');
  for (const d of diffs) {
    const news = d.news.includes(',') || d.news.includes('"')
      ? `"${d.news.replace(/"/g, '""')}"`
      : d.news;
    console.log(`${d.id},${d.s1},${d.s2},${news}`);
  }
}

// Save to file
const csvOut = ['id,sentiment_from_1st_file,sentiment_from_2nd_file,news'];
for (const d of diffs) {
  const news = d.news.includes(',') || d.news.includes('"')
    ? `"${d.news.replace(/"/g, '""')}"`
    : d.news;
  csvOut.push(`${d.id},${d.s1},${d.s2},${news}`);
}
writeFileSync(OUT, csvOut.join('\n') + '\n', 'utf8');
console.log(`\n[ok] wrote ${diffs.length} differences to ${OUT}`);
