// Sky today (NASA's Astronomy Picture of the Day) and Asteroids (near-Earth close approaches).
// Data comes from the AstroNotes Worker when one is set up (config.js: nasaApi), otherwise straight
// from NASA with its shared demo key. Answers are checked by src/lib/nasa-data.ts and kept in this
// browser for a while, so revisits don't use up NASA's limits. Loaded on demand.
import {
  normalizeApod, normalizeNeoFeed, apodUpstream, neoUpstream, neoSummary, apodNote, neoNote,
  validDate, addDays, weekStart, isoDate, APOD_FIRST, type Apod, type Neo,
} from '../lib/nasa-data';
import { esc, store } from '../lib/util';
import { plot, ACC, ICE } from '../lib/chart';
import './nasa.css';

export interface NasaHooks {
  /** The Worker's address from config.js, or '' for NASA's demo key. */
  api(): string;
  createNote(title: string, body: string): void;
}
class NasaError extends Error { constructor(message: string, readonly kind: 'limit' | 'offline' | 'nodata' | 'other') { super(message); } }

const CACHE = 'astronotes.nasa.cache', VIEW = 'astronotes.nasa.view', MAX_CACHED = 40, H = 3600_000;
const fmt = (n: number, d = 0) => n.toLocaleString('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d });
const dayName = (s: string) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The Worker address, if it is a sensible one: https, or a local dev server. */
export function workerBase(v: string): string | null {
  try {
    const u = new URL(v.trim());
    if (u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname))) return u.origin;
  } catch { /* not an address */ }
  return null;
}

/** Our cleaned shapes back into NASA's, so data from the Worker or this browser's cache is checked
 *  by exactly the same rules as data straight from NASA (in case either was tampered with). */
const apodAgain = (raw: unknown) => {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Apod;
  return normalizeApod({ date: a.date, title: a.title, explanation: a.explanation, copyright: a.copyright, media_type: a.mediaType, url: a.mediaType === 'video' ? a.video : a.image, hdurl: a.hd, thumbnail_url: a.image });
};
const neoAgain = (raw: unknown) => Array.isArray(raw) ? normalizeNeoFeed({ near_earth_objects: { all: (raw as Neo[]).map(n => n && typeof n === 'object' ? {
  id: n.id, name: n.name, nasa_jpl_url: n.page, is_potentially_hazardous_asteroid: n.hazardous,
  estimated_diameter: { meters: { estimated_diameter_min: n.sizeMinM, estimated_diameter_max: n.sizeMaxM } },
  close_approach_data: [{ orbiting_body: 'Earth', close_approach_date: n.date, epoch_date_close_approach: n.time, miss_distance: { kilometers: n.missKm }, relative_velocity: { kilometers_per_second: n.speedKms } }],
} : null) } }) : null;

class NasaApi {
  constructor(private hooks: NasaHooks) {}
  get base() { return workerBase(this.hooks.api()); }
  get usesDemoKey() { return !this.base; }

  apod(date?: string): Promise<Apod> {
    return this.get(`apod:${date ?? 'today:' + isoDate(new Date())}`, date ? 30 * 24 * H : H,
      this.base ? `${this.base}/apod${date ? `?date=${date}` : ''}` : apodUpstream('DEMO_KEY', date),
      this.base ? apodAgain : normalizeApod, apodAgain);
  }
  neo(start: string): Promise<Neo[]> {
    return this.get(`neo:${start}`, 6 * H,
      this.base ? `${this.base}/neo?start=${start}` : neoUpstream('DEMO_KEY', start),
      this.base ? neoAgain : (raw: unknown) => normalizeNeoFeed(raw), neoAgain);
  }

  private async get<T>(key: string, ttl: number, url: string, fromNetwork: (raw: unknown) => T | null, fromCache: (raw: unknown) => T | null): Promise<T> {
    const cache = store.get(CACHE, {}) as Record<string, { at: number; ttl: number; data: unknown }>;
    const hit = cache[key];
    if (hit && Date.now() - hit.at < hit.ttl) { const d = fromCache(hit.data); if (d) return d; }
    let res: Response;
    try { res = await fetch(url, { headers: { accept: 'application/json' } }); }
    catch { throw new NasaError('Could not reach NASA. Check your connection and try again.', 'offline'); }
    if (!res.ok) {
      let detail = '';
      try { detail = ((await res.json()) as { error?: string }).error || ''; } catch { /* not JSON */ }
      detail = detail.slice(0, 300);
      if (res.status === 429 || (res.status === 503 && /limit/i.test(detail))) throw new NasaError(this.usesDemoKey
        ? "NASA's shared demo key has reached its limit for now (30 requests an hour, 50 a day). Try again later, or set up your own key (see the README, “NASA data”)."
        : detail || "NASA's hourly limit was reached. Try again in an hour.", 'limit');
      if (res.status === 400 || res.status === 404) throw new NasaError(detail || 'NASA has nothing for that date.', 'nodata');
      throw new NasaError(detail || `NASA did not answer properly (${res.status}). Try again later.`, 'other');
    }
    let raw: unknown;
    try { raw = await res.json(); } catch { raw = null; }
    const data = fromNetwork(raw);
    if (data === null) throw new NasaError('NASA sent something unexpected.', 'other');
    cache[key] = { at: Date.now(), ttl, data };                   // only cleaned data is kept
    for (const k of Object.keys(cache).sort((a, b) => cache[b].at - cache[a].at).slice(MAX_CACHED)) delete cache[k];
    store.set(CACHE, cache);
    return data;
  }
}

export class NasaView {
  private api: NasaApi;
  private view: { sky: string | null; neo: string | null };
  private apod: Apod | null = null; private neos: Neo[] | null = null;
  private skyLoaded = false; private neoLoaded = false; private ro: ResizeObserver;

  constructor(private sky: HTMLElement, private neo: HTMLElement, private hooks: NasaHooks) {
    this.api = new NasaApi(hooks);
    this.view = { sky: null, neo: null, ...store.get(VIEW, {}) };
    const today = isoDate(new Date());
    sky.innerHTML = `
      <div class="nasa-head"><h2>Sky today</h2>
        <div class="nasa-nav" role="group" aria-label="Choose a day">
          <button type="button" class="btn sm" data-sky="prev" aria-label="Previous day">‹</button>
          <input type="date" class="nasa-date" min="${APOD_FIRST}" max="${today}" aria-label="Day">
          <button type="button" class="btn sm" data-sky="next" aria-label="Next day">›</button>
          <button type="button" class="btn sm" data-sky="today">Today</button>
        </div></div>
      <div class="nasa-body" aria-live="polite"><p class="empty">Loading NASA's picture of the day…</p></div>
      <p class="nasa-src"></p>`;
    neo.innerHTML = `
      <div class="nasa-head"><h2>Asteroids passing Earth</h2>
        <div class="nasa-nav" role="group" aria-label="Choose a week">
          <button type="button" class="btn sm" data-neo="prev" aria-label="Previous week">‹</button>
          <span class="nasa-week"></span>
          <button type="button" class="btn sm" data-neo="next" aria-label="Next week">›</button>
          <button type="button" class="btn sm" data-neo="this">This week</button>
        </div></div>
      <div class="nasa-body" aria-live="polite"><p class="empty">Loading this week's close approaches…</p></div>
      <p class="nasa-src"></p>`;
    sky.addEventListener('click', e => this.onSky(e));
    sky.querySelector<HTMLInputElement>('.nasa-date')!.addEventListener('change', e => { const v = (e.target as HTMLInputElement).value; if (validDate(v, APOD_FIRST, today)) this.loadSky(v); });
    neo.addEventListener('click', e => this.onNeo(e));
    this.ro = new ResizeObserver(() => this.drawChart());
  }

  showSky() { if (!this.skyLoaded) { this.skyLoaded = true; this.loadSky(this.view.sky); } }
  showNeo() { if (!this.neoLoaded) { this.neoLoaded = true; this.loadNeo(this.view.neo ?? weekStart(isoDate(new Date()))); } }

  private source(el: HTMLElement) {
    el.querySelector('.nasa-src')!.innerHTML = this.api.usesDemoKey
      ? `Data: NASA, through its shared demo key (limited to 30 requests an hour). Answers are kept in this browser for a while to save requests.`
      : `Data: NASA, through your AstroNotes server.`;
  }
  private busy(el: HTMLElement, msg: string) { el.querySelector('.nasa-body')!.innerHTML = `<p class="empty">${esc(msg)}</p>`; }
  private failed(el: HTMLElement, err: unknown, retry: string) {
    const msg = err instanceof NasaError ? err.message : 'Something went wrong loading NASA data.';
    el.querySelector('.nasa-body')!.innerHTML = `<div class="nasa-err" role="alert"><p>${esc(msg)}</p><button type="button" class="btn sm" ${retry}>Try again</button></div>`;
  }

  /* ---------- Sky today ---------- */
  private async loadSky(date: string | null) {
    this.view.sky = date; store.set(VIEW, this.view);
    const input = this.sky.querySelector<HTMLInputElement>('.nasa-date')!;
    if (date) input.value = date;
    this.busy(this.sky, 'Loading NASA\'s picture of the day…'); this.source(this.sky);
    try {
      const a = await this.api.apod(date ?? undefined);
      if (date !== this.view.sky) return;                       // a newer choice came in meanwhile
      this.apod = a; input.value = a.date;
      this.sky.querySelector<HTMLButtonElement>('[data-sky=next]')!.disabled = a.date >= isoDate(new Date());
      this.sky.querySelector<HTMLButtonElement>('[data-sky=prev]')!.disabled = a.date <= APOD_FIRST;
      this.renderSky(a);
    } catch (err) { if (date === this.view.sky) this.failed(this.sky, err, 'data-sky="retry"'); }
  }
  private renderSky(a: Apod) {
    const pic = a.image
      ? `<a class="nasa-pic" href="${esc(a.video ?? a.hd ?? a.image)}" target="_blank" rel="noopener"><img src="${esc(a.image)}" alt="${esc(a.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">${a.video ? '<span class="play" aria-hidden="true">▶</span>' : ''}</a>`
      : '';
    const paras = a.explanation.split(/\n{2,}/).map(p => `<p>${esc(p)}</p>`).join('');
    this.sky.querySelector('.nasa-body')!.innerHTML = `
      ${pic}
      <h3 class="nasa-title">${esc(a.title)}</h3>
      <p class="nasa-meta">${esc(dayName(a.date))} ${a.date.slice(0, 4)}${a.copyright ? ` · Credit: ${esc(a.copyright)}` : ''}${a.mediaType === 'video' ? ' · Video' : ''}</p>
      <div class="nasa-text">${paras}</div>
      <div class="acts"><button type="button" class="btn sm primary" data-sky="save">Save to notes</button>
        ${a.video ? `<a class="btn sm" href="${esc(a.video)}" target="_blank" rel="noopener">Watch the video</a>` : ''}
        <a class="btn sm ghost" href="${esc(a.page)}" target="_blank" rel="noopener">Open on apod.nasa.gov</a></div>`;
  }
  private onSky(e: Event) {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sky]'); if (!b) return;
    const cur = this.apod?.date ?? isoDate(new Date()), today = isoDate(new Date());
    const act = b.dataset.sky;
    if (act === 'prev' && cur > APOD_FIRST) this.loadSky(addDays(cur, -1));
    else if (act === 'next' && cur < today) this.loadSky(addDays(cur, 1) >= today ? null : addDays(cur, 1));
    else if (act === 'today') this.loadSky(null);
    else if (act === 'retry') this.loadSky(this.view.sky);
    else if (act === 'save' && this.apod) { const n = apodNote(this.apod); this.hooks.createNote(n.title, n.body); }
  }

  /* ---------- Asteroids ---------- */
  private async loadNeo(start: string) {
    this.view.neo = start; store.set(VIEW, this.view);
    this.neo.querySelector('.nasa-week')!.textContent = `${dayName(start)} – ${dayName(addDays(start, 6))}`;
    this.busy(this.neo, 'Loading close approaches…'); this.source(this.neo);
    try {
      const list = await this.api.neo(start);
      if (start !== this.view.neo) return;
      this.neos = list; this.renderNeo(list, start);
    } catch (err) { if (start === this.view.neo) this.failed(this.neo, err, 'data-neo="retry"'); }
  }
  private renderNeo(list: Neo[], start: string) {
    const s = neoSummary(list);
    const rows = list.map(n => `<tr${n.hazardous ? ' class="haz"' : ''}>
      <th scope="row">${n.page ? `<a href="${esc(n.page)}" target="_blank" rel="noopener">${esc(n.name)}</a>` : esc(n.name)}</th>
      <td>${esc(dayName(n.date).split(' ').slice(1).join(' '))} ${new Date(n.time).toISOString().slice(11, 16)}</td>
      <td class="num">${fmt(n.missLd, 1)}</td><td class="num">${fmt(n.missKm / 1e6, 2)}</td>
      <td class="num">${fmt(n.speedKms, 1)}</td><td class="num">${fmt(n.sizeMinM)}–${fmt(n.sizeMaxM)}</td>
      <td>${n.hazardous ? '<span class="badge">Potentially hazardous</span>' : ''}</td></tr>`).join('');
    this.neo.querySelector('.nasa-body')!.innerHTML = !list.length ? `<p class="empty">No close approaches recorded for this week.</p>` : `
      <div class="stats">
        <div><b>${s.count}</b><span>asteroids pass Earth</span></div>
        <div><b>${s.hazardous}</b><span>flagged potentially hazardous</span></div>
        <div><b>${fmt(s.closest!.missLd, 1)} LD</b><span>closest: ${esc(s.closest!.name)}</span></div>
        <div><b>${fmt(s.biggest!.sizeMaxM)} m</b><span>biggest: ${esc(s.biggest!.name)}</span></div>
      </div>
      <canvas class="neo-chart" role="img" aria-label="Chart of miss distance by day: ${s.count} asteroids, closest ${esc(s.closest!.name)} at ${fmt(s.closest!.missLd, 1)} times the Moon's distance. The table below has every value."></canvas>
      <p class="hint">Miss distance in LD: 1 LD is the Moon's distance (384 400 km). Dots in coral are flagged potentially hazardous, which is about size and orbit, not a predicted impact.</p>
      <div class="tablewrap"><table class="neo-table"><caption>Close approaches, ${esc(dayName(start))} to ${esc(dayName(addDays(start, 6)))}, closest first</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Closest (UTC)</th><th scope="col">Miss (LD)</th><th scope="col">Miss (million km)</th><th scope="col">Speed (km/s)</th><th scope="col">Size (m)</th><th scope="col"><span class="sr">Hazard</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <div class="acts"><button type="button" class="btn sm primary" data-neo="save">Save to notes</button></div>`;
    const cv = this.neo.querySelector<HTMLCanvasElement>('.neo-chart')!;
    this.ro.disconnect(); this.ro.observe(cv);
    this.drawChart();
  }
  private drawChart() {
    const cv = this.neo.querySelector<HTMLCanvasElement>('.neo-chart'), list = this.neos, start = this.view.neo;
    if (!cv || !list || !list.length || !start || !cv.isConnected) return;
    const t0 = Date.parse(start + 'T00:00:00Z'), day = 864e5;
    const lo = Math.min(...list.map(n => n.missLd)), hi = Math.max(...list.map(n => n.missLd));
    const y0 = Math.pow(10, Math.floor(Math.log10(Math.max(lo / 1.5, 1e-3)))), y1 = Math.pow(10, Math.ceil(Math.log10(hi * 1.5)));
    const yt = [] as { v: number; l: string }[];
    for (let v = y0; v <= y1 * 1.0001; v *= 10) yt.push({ v, l: v >= 1 ? fmt(v) : String(+v.toPrecision(1)) });
    plot(cv, {
      xd: [-0.25, 7.25], yd: [y0, y1], ylog: true, padL: 44,
      xt: Array.from({ length: 7 }, (_, i) => { const [wd, d] = dayName(addDays(start, i)).split(' '); return { v: i + 0.5, l: cv.clientWidth < 520 ? d : `${wd} ${d}` }; }),
      yt, series: [], refs: [{ y: 1, l: 'Moon' }],
      marks: list.map(n => ({ x: Math.min(6.999, Math.max(0, (n.time - t0) / day)), y: n.missLd, color: n.hazardous ? ACC : ICE })),
    });
  }
  private onNeo(e: Event) {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-neo]'); if (!b) return;
    const cur = this.view.neo ?? weekStart(isoDate(new Date()));
    const act = b.dataset.neo;
    if (act === 'prev') this.loadNeo(addDays(cur, -7));
    else if (act === 'next') this.loadNeo(addDays(cur, 7));
    else if (act === 'this') this.loadNeo(weekStart(isoDate(new Date())));
    else if (act === 'retry') this.loadNeo(cur);
    else if (act === 'save' && this.neos) { const n = neoNote(this.neos, cur); this.hooks.createNote(n.title, n.body); }
  }
}
