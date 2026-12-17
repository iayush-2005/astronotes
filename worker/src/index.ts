// AstroNotes API: a small Cloudflare Worker between the website and NASA. It keeps the NASA key
// secret (a Worker secret, never in the website), answers only AstroNotes' own pages, caches NASA's
// answers so they are fetched rarely, and passes everything through the same checks as the app
// (src/lib/nasa-data.ts). Deploy: see the README, "NASA data".
import { normalizeApod, normalizeNeoFeed, apodUpstream, neoUpstream, validDate, addDays, isoDate, APOD_FIRST } from '../../src/lib/nasa-data';

export interface Env { NASA_KEY?: string; ALLOWED_ORIGINS?: string }
export interface Deps {
  fetch: (input: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>;
  cache?: { match(req: Request): Promise<Response | undefined>; put(req: Request, res: Response): Promise<void> };
  waitUntil?: (p: Promise<unknown>) => void;
  now?: () => number;
}
const DEFAULT_ORIGINS = 'https://iayush-2005.github.io,http://localhost:8000,http://localhost:4173';
const HOUR = 3600;

function json(body: unknown, status: number, origin: string | null, maxAge = 0): Response {
  const h: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    vary: 'Origin',
  };
  if (origin) h['access-control-allow-origin'] = origin;
  return new Response(JSON.stringify(body), { status, headers: h });
}
const fail = (status: number, error: string, origin: string | null) => json({ error }, status, origin);

/** NASA's answer as one of our errors: never its raw text, which could contain the key. */
function upstreamError(status: number, origin: string | null): Response {
  if (status === 429) return fail(503, "NASA's hourly limit was reached. Try again in an hour.", origin);
  if (status === 403 || status === 401) return fail(502, 'NASA refused the API key. Check the NASA_KEY secret.', origin);
  if (status === 400 || status === 404) return fail(404, 'NASA has nothing for that date.', origin);
  return fail(502, 'NASA did not answer properly. Try again later.', origin);
}

export async function handle(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
  const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map(s => s.trim()).filter(Boolean);
  const origin = req.headers.get('origin');
  const ok = origin !== null && allowed.includes(origin);

  if (path === '/' || path === '/health') {
    return json({ ok: true, service: 'AstroNotes API', nasaKey: env.NASA_KEY ? 'own key' : 'demo key' }, 200, ok ? origin : null);
  }
  if (req.method === 'OPTIONS') {
    if (!ok) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin!, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400', vary: 'Origin' } });
  }
  if (req.method !== 'GET') return fail(405, 'Only GET is supported.', ok ? origin : null);
  if (!ok) return fail(403, 'This server only answers the AstroNotes website.', null);

  const now = deps.now ? deps.now() : Date.now(), today = isoDate(new Date(now));
  const key = env.NASA_KEY || 'DEMO_KEY';
  let upstream: string, normalize: (raw: unknown) => unknown, ttl: number, cacheKey: string;
  if (path === '/apod') {
    const date = url.searchParams.get('date');
    if (date !== null && !validDate(date, APOD_FIRST, addDays(today, 1))) return fail(400, `date must be a day between ${APOD_FIRST} and today (YYYY-MM-DD).`, origin);
    upstream = apodUpstream(key, date ?? undefined);
    normalize = raw => normalizeApod(raw);
    ttl = date && date < addDays(today, -1) ? 7 * 24 * HOUR : HOUR;      // past days never change
    cacheKey = `https://cache.astronotes/apod?date=${date ?? 'today:' + today}`;
  } else if (path === '/neo') {
    const start = url.searchParams.get('start');
    if (!validDate(start, addDays(today, -365 * 50), addDays(today, 365 * 50))) return fail(400, 'start must be a day (YYYY-MM-DD) within 50 years of today.', origin);
    upstream = neoUpstream(key, start);
    normalize = raw => normalizeNeoFeed(raw);
    ttl = 6 * HOUR;
    cacheKey = `https://cache.astronotes/neo?start=${start}`;
  } else return fail(404, 'Unknown address. Use /apod or /neo.', origin);

  const cacheReq = new Request(cacheKey);
  const hit = deps.cache ? await deps.cache.match(cacheReq) : undefined;
  if (hit) return json(await hit.json(), 200, origin, ttl);

  let res: Response;
  try { res = await askNasa(deps, upstream); }
  catch (e) {
    const err = e as { name?: string; message?: string };
    // Logged for `wrangler tail` and the dashboard's logs; the key is masked in case it appears.
    console.error('NASA request failed:', err?.name, String(err?.message ?? '').replace(/api_key=[^&\s]+/g, 'api_key=***'));
    return err?.name === 'TimeoutError' ? fail(504, 'NASA took too long to answer. Try again shortly.', origin)
      : fail(502, "Could not reach NASA's servers. Try again shortly.", origin);
  }
  if (!res.ok) { console.error('NASA answered', res.status); return upstreamError(res.status, origin); }
  let data: unknown;
  try { data = normalize(await res.json()); } catch { data = null; }
  if (data === null || (Array.isArray(data) && data.length === 0 && path === '/apod')) return fail(502, 'NASA sent something unexpected.', origin);
  if (deps.cache) {
    const put = deps.cache.put(cacheReq, new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } }));
    if (deps.waitUntil) deps.waitUntil(put); else await put;
  }
  return json(data, 200, origin, ttl);
}

/** NASA's API is sometimes slow or drops a connection: wait up to 15 s, and try once more after a
 *  network error or a 5xx answer. It identifies itself, as api.nasa.gov asks of programs. */
const USER_AGENT = 'AstroNotes/2.0 (+https://github.com/iayush-2005/astronotes)';
export const NASA_TIMEOUT_MS = 15_000;
async function askNasa(deps: Deps, upstream: string): Promise<Response> {
  const once = () => deps.fetch(upstream, { signal: AbortSignal.timeout(NASA_TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': USER_AGENT } });
  let first: Response;
  try { first = await once(); }
  catch (e) { if ((e as { name?: string })?.name === 'TimeoutError') throw e; return once(); }
  return first.status >= 500 ? once() : first;
}

interface Ctx { waitUntil(p: Promise<unknown>): void }
export default {
  fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const cache = (globalThis as unknown as { caches?: { default: Deps['cache'] } }).caches?.default;
    return handle(req, env, { fetch: (u, init) => fetch(u, init), cache, waitUntil: p => ctx.waitUntil(p) });
  },
};
