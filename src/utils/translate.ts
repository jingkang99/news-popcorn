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

/** Primary: Google Translate web endpoint (keyless, CORS-open). */
async function translateViaGoogle(text: string, signal?: AbortSignal): Promise<string> {
  const qs = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: TARGET, dt: 't', q: text });
  const res = await fetch(`${ENDPOINT}?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`google ${res.status}`);

  const data = (await res.json()) as [unknown[][] | null];
  const segments = data[0];
  if (!Array.isArray(segments)) throw new Error('google: payload not understood');

  // Each segment is [translatedPart, sourcePart, ...]; parts join into the text
  return segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('');
}

/**
 * Fallback: MyMemory (keyless, CORS-open). Free anonymous tier is
 * ~5k chars/day — fine for headlines, not for bulk use. Kept because
 * some devices/networks block or fail the Google endpoint.
 */
async function translateViaMyMemory(text: string, signal?: AbortSignal): Promise<string> {
  const qs = new URLSearchParams({ q: text, langpair: `en|${TARGET}` });
  const res = await fetch(`https://api.mymemory.translated.net/get?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`mymemory ${res.status}`);
  const data = (await res.json()) as { responseData?: { translatedText?: string } };
  const out = data.responseData?.translatedText;
  if (!out) throw new Error('mymemory: payload not understood');
  return out;
}

async function translateOne(text: string, signal?: AbortSignal): Promise<string> {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;

  let out: string;
  try {
    out = await translateViaGoogle(text, signal);
  } catch (err) {
    // Abort (timeout / unmount) must not fall through to the fallback
    if ((err as Error)?.name === 'AbortError') throw err;
    console.warn('[translate] google failed, trying MyMemory:', err);
    out = await translateViaMyMemory(text, signal);
  }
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
