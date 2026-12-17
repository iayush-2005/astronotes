import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { handle, type Deps, type Env } from './index';

const fixture = (f: string) => readFileSync(new URL(`../../qa/fixtures/${f}`, import.meta.url), 'utf8');
const SITE = 'https://iayush-2005.github.io', KEY = 'n4sAsecretKEY0123456789abcdefghijklmnop';
const NOW = Date.parse('2026-12-17T08:00:00Z');

/** A fake NASA and a fake edge cache, recording what the Worker asks for. */
type Init = { signal?: AbortSignal; headers?: Record<string, string> };
function setup(nasa: (url: string, init?: Init) => Response | Promise<Response> = u => new Response(u.includes('/apod') ? fixture('apod.json') : fixture('neo-feed.json'))) {
  const calls: string[] = [], store = new Map<string, string>();
  const deps: Deps = {
    fetch: async (u, init) => { calls.push(u); return nasa(u, init); },
    cache: { match: async r => store.has(r.url) ? new Response(store.get(r.url)) : undefined, put: async (r, res) => { store.set(r.url, await res.text()); } },
    now: () => NOW,
  };
  const env: Env = { NASA_KEY: KEY };
  const get = (path: string, origin: string | null = SITE, method = 'GET') => handle(new Request('https://astronotes-api.example.workers.dev' + path, { method, headers: origin ? { origin } : {} }), env, deps);
  return { calls, store, deps, env, get };
}

describe('who may use it', () => {
  test('the AstroNotes site gets data with a CORS header naming it', async () => {
    const r = await setup().get('/apod');
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
  test('other websites and scripts without an Origin are refused, and NASA is never called for them', async () => {
    const s = setup();
    expect((await s.get('/apod', 'https://evil.example')).status).toBe(403);
    expect((await s.get('/apod', null)).status).toBe(403);
    expect((await s.get('/apod', 'https://iayush-2005.github.io.evil.example')).status).toBe(403);
    expect(s.calls).toEqual([]);
  });
  test('the browser pre-flight check is answered for the site only; only GET is allowed', async () => {
    const s = setup();
    expect((await s.get('/apod', SITE, 'OPTIONS')).status).toBe(204);
    expect((await s.get('/apod', 'https://evil.example', 'OPTIONS')).status).toBe(403);
    expect((await s.get('/apod', SITE, 'POST')).status).toBe(405);
  });
  test('the health check works from anywhere and says which key is in use, never the key itself', async () => {
    const r = await setup().get('/health', null);
    const body = await r.text();
    expect(JSON.parse(body)).toEqual({ ok: true, service: 'AstroNotes API', nasaKey: 'own key' });
    expect(body).not.toContain(KEY);
  });
});

describe('asking NASA', () => {
  test('the key is used towards NASA but never appears in any answer', async () => {
    const s = setup();
    for (const p of ['/apod', '/apod?date=2026-12-14', '/neo?start=2026-12-14']) expect(await (await s.get(p)).text()).not.toContain(KEY);
    expect(s.calls.every(u => u.includes(`api_key=${KEY}`))).toBe(true);
  });
  test('without a key it falls back to NASA\'s shared demo key', async () => {
    const s = setup(); delete s.env.NASA_KEY;
    await s.get('/apod');
    expect(s.calls[0]).toContain('api_key=DEMO_KEY');
  });
  test('answers are the cleaned shapes, not NASA\'s raw text', async () => {
    const s = setup();
    const apod = await (await s.get('/apod?date=2026-12-14')).json() as Record<string, unknown>;
    expect(Object.keys(apod).sort()).toEqual(['copyright', 'date', 'explanation', 'hd', 'image', 'mediaType', 'page', 'title', 'video']);
    const neo = await (await s.get('/neo?start=2026-12-14')).json() as unknown[];
    expect(neo).toHaveLength(8);
    expect(s.calls[1]).toContain('start_date=2026-12-14&end_date=2026-12-20');
  });
  test('bad dates are refused before NASA is asked', async () => {
    const s = setup();
    for (const p of ['/apod?date=1990-01-01', '/apod?date=2027-05-01', '/apod?date=garbage', '/neo', '/neo?start=2026-13-01', '/neo?start=2300-01-01', '/nope'])
      expect((await s.get(p)).status, p).toBeGreaterThanOrEqual(400);
    expect(s.calls).toEqual([]);
  });
});

describe('caching', () => {
  test('a second visitor is answered from the cache, without asking NASA again', async () => {
    const s = setup();
    await s.get('/apod?date=2026-12-14'); await s.get('/apod?date=2026-12-14'); await s.get('/neo?start=2026-12-14'); await s.get('/neo?start=2026-12-14');
    expect(s.calls).toHaveLength(2);
  });
  test('past days are kept for a week, today for an hour, asteroid weeks for six hours', async () => {
    const s = setup();
    expect((await s.get('/apod?date=2026-12-01')).headers.get('cache-control')).toBe('public, max-age=604800');
    expect((await s.get('/apod')).headers.get('cache-control')).toBe('public, max-age=3600');
    expect((await s.get('/neo?start=2026-12-14')).headers.get('cache-control')).toBe('public, max-age=21600');
  });
  test('errors are never cached', async () => {
    let n = 0;
    const s = setup(() => (++n <= 2 ? new Response('{}', { status: 500 }) : new Response(fixture('apod.json'))));   // fails twice (first try and retry)
    expect((await s.get('/apod')).status).toBe(502);
    expect((await s.get('/apod')).status).toBe(200);
  });
});

describe('when NASA has trouble', () => {
  const status = async (nasa: (u: string, init?: Init) => Response | Promise<Response>) => {
    const r = await setup(nasa).get('/apod'); return [r.status, ((await r.json()) as { error: string }).error];
  };
  test('limit reached, key refused, no picture, broken answer, no answer: clear messages, no raw NASA text', async () => {
    expect(await status(() => new Response(`rate limited for ${KEY}`, { status: 429 }))).toEqual([503, "NASA's hourly limit was reached. Try again in an hour."]);
    expect(await status(() => new Response('bad key', { status: 403 }))).toEqual([502, 'NASA refused the API key. Check the NASA_KEY secret.']);
    expect(await status(() => new Response('{}', { status: 400 }))).toEqual([404, 'NASA has nothing for that date.']);
    expect(await status(() => new Response('<html>oops</html>'))).toEqual([502, 'NASA sent something unexpected.']);
    expect(await status(() => { throw new Error('network'); })).toEqual([502, "Could not reach NASA's servers. Try again shortly."]);
    expect(await status(() => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); })).toEqual([504, 'NASA took too long to answer. Try again shortly.']);
  });
  test('a dropped connection or a NASA server error is retried once', async () => {
    let calls = 0;
    const flaky = () => { calls++; if (calls === 1) throw new Error('reset'); return new Response(fixture('apod.json')); };
    expect((await setup(flaky).get('/apod')).status).toBe(200); expect(calls).toBe(2);
    calls = 0;
    const busy = () => { calls++; return calls === 1 ? new Response('busy', { status: 503 }) : new Response(fixture('apod.json')); };
    expect((await setup(busy).get('/apod')).status).toBe(200); expect(calls).toBe(2);
  });
  test('NASA is asked with a User-Agent and a timeout', async () => {
    let init: Init | undefined;
    await setup((_u: string, i?: Init) => { init = i; return new Response(fixture('apod.json')); }).get('/apod');
    expect(init?.headers?.['user-agent']).toMatch(/^AstroNotes\//); expect(init?.signal).toBeDefined();
  });
  test('hostile content from NASA comes out cleaned', async () => {
    const evil = { ...JSON.parse(fixture('apod.json')), url: 'javascript:alert(1)', hdurl: 'https://evil.example/x.jpg' };
    const r = await (await setup(() => new Response(JSON.stringify(evil))).get('/apod')).json() as { image: unknown; hd: unknown };
    expect([r.image, r.hd]).toEqual([null, null]);
  });
});
