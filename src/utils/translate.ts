/**
 * Client-side translation via Google Translate's keyless web endpoint
 * (translate.googleapis.com/translate_a/single, client=gtx) — the same
 * service the public translate widget uses. Verified CORS-open
 * (Access-Control-Allow-Origin: *), so it works from the browser.
 *
 * NOTE: unofficial endpoint; for production-grade SLAs swap in the
 * official Google Cloud Translation API behind a backend proxy.
 */
const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const TARGET = 'zh-CN';

/** original text → translation, survives page switches */
const cache = new Map<string, string>();

async function translateOne(text: string, signal?: AbortSignal): Promise<string> {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;

  const qs = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: TARGET, dt: 't', q: text });
  const res = await fetch(`${ENDPOINT}?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`Translation request failed (${res.status})`);

  const data = (await res.json()) as [unknown[][] | null];
  const segments = data[0];
  if (!Array.isArray(segments)) throw new Error('Translation payload not understood');

  // Each segment is [translatedPart, sourcePart, ...]; parts join into the text
  const out = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('');
  cache.set(text, out);
  return out;
}

/** Translate a list of headlines with a small concurrency cap. */
export async function translateList(texts: string[], signal?: AbortSignal): Promise<string[]> {
  const LIMIT = 6;
  const out: string[] = new Array(texts.length);
  let next = 0;

  async function worker() {
    while (next < texts.length) {
      const i = next++;
      out[i] = await translateOne(texts[i], signal);
    }
  }

  await Promise.all(Array.from({ length: Math.min(LIMIT, texts.length) }, worker));
  return out;
}
