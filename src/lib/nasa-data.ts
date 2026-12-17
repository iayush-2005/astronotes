// NASA data for the Sky today and Asteroids panes, shared by the app (src/nasa) and the Cloudflare
// Worker (worker/src). Everything NASA returns passes through here: dates are checked, text is
// trimmed and length-limited, and only https links survive (pictures only from known NASA and video
// hosts), so a bad or hostile response can't put anything unsafe on the page.

export const APOD_FIRST = '1995-06-16';   // the first Astronomy Picture of the Day
export const NASA_API = 'https://api.nasa.gov';
export const LUNAR_KM = 384_400;

export interface Apod {
  date: string; title: string; explanation: string; copyright: string;
  mediaType: 'image' | 'video' | 'other';
  image: string | null;     // picture to show (the photo, or a video's thumbnail)
  hd: string | null;        // full-size photo
  video: string | null;     // link to watch, for videos
  page: string;             // the day's page on apod.nasa.gov
}
export interface Neo {
  id: string; name: string; date: string; time: number;
  missKm: number; missLd: number; speedKms: number;
  sizeMinM: number; sizeMaxM: number; hazardous: boolean; page: string | null;
}

/* ---------- dates ---------- */
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export function validDate(s: unknown, min = APOD_FIRST, max = isoDate(new Date(Date.now() + 864e5))): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && isoDate(d) === s && s >= min && s <= max;
}
export const addDays = (s: string, n: number) => isoDate(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
/** Monday of the week that holds `s`. */
export const weekStart = (s: string) => addDays(s, -((new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7));

/* ---------- text and links ---------- */
const text = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+\n/g, '\n').trim().slice(0, max) : '';
const IMAGE_HOSTS = /(^|\.)(nasa\.gov|ytimg\.com|youtube\.com|vimeocdn\.com)$/i;
const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|vimeo\.com|nasa\.gov)$/i;
/** An https address, optionally only from certain hosts; anything else (javascript:, data:, http:) is dropped. */
export function safeUrl(v: unknown, hosts?: RegExp): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null;
  let u: URL;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (hosts && !hosts.test(u.hostname)) return null;
  return u.href;
}
/** YouTube embed addresses become normal watch links (we link to videos; we don't embed them). */
function watchUrl(v: unknown): string | null {
  const u = safeUrl(v, VIDEO_HOSTS); if (!u) return null;
  const m = /youtube(?:-nocookie)?\.com\/embed\/([\w-]{6,20})/.exec(u);
  return m ? `https://www.youtube.com/watch?v=${m[1]}` : u.replace('player.vimeo.com/video/', 'vimeo.com/');
}
const apodPage = (date: string) => `https://apod.nasa.gov/apod/ap${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}.html`;

/* ---------- Astronomy Picture of the Day ---------- */
export function normalizeApod(raw: unknown): Apod | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!validDate(r.date, APOD_FIRST, '2999-12-31')) return null;
  const title = text(r.title, 300);
  if (!title) return null;
  const mediaType = r.media_type === 'image' ? 'image' : r.media_type === 'video' ? 'video' : 'other';
  const image = mediaType === 'image' ? safeUrl(r.url, IMAGE_HOSTS) : safeUrl(r.thumbnail_url, IMAGE_HOSTS);
  return {
    date: r.date, title, explanation: text(r.explanation, 6000), copyright: text(r.copyright, 200).replace(/\n/g, ' '),
    mediaType, image,
    hd: mediaType === 'image' ? safeUrl(r.hdurl, IMAGE_HOSTS) ?? image : null,
    video: mediaType === 'video' ? watchUrl(r.url) : null,
    page: apodPage(r.date),
  };
}
export const apodUpstream = (key: string, date?: string) =>
  `${NASA_API}/planetary/apod?${new URLSearchParams({ api_key: key, thumbs: 'true', ...(date ? { date } : {}) })}`;

/* ---------- near-Earth asteroids (NeoWs feed: at most 7 days at a time) ---------- */
const num = (v: unknown) => { const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN; return Number.isFinite(n) ? n : NaN; };
export function normalizeNeoFeed(raw: unknown, limit = 500): Neo[] {
  const days = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).near_earth_objects : null;
  if (!days || typeof days !== 'object') return [];
  const out: Neo[] = [], seen = new Set<string>();
  for (const list of Object.values(days as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    for (const o of list as Record<string, any>[]) {
      if (!o || typeof o !== 'object' || out.length >= limit) continue;
      const ca = Array.isArray(o.close_approach_data) ? o.close_approach_data.find((c: any) => c && c.orbiting_body === 'Earth') : null;
      const id = text(o.id, 40);
      if (!ca || !id || seen.has(id)) continue;
      const missKm = num(ca.miss_distance?.kilometers), speed = num(ca.relative_velocity?.kilometers_per_second);
      const dm = o.estimated_diameter?.meters ?? {}, lo = num(dm.estimated_diameter_min), hi = num(dm.estimated_diameter_max);
      const time = num(ca.epoch_date_close_approach), date = text(ca.close_approach_date, 10);
      if (!(missKm >= 0) || !(speed >= 0) || !(lo >= 0) || !(hi >= lo) || !validDate(date, '1900-01-01', '2200-12-31')) continue;
      seen.add(id);
      out.push({
        id, name: text(o.name, 80).replace(/^\((.*)\)$/, '$1'), date, time: Number.isFinite(time) ? time : Date.parse(date + 'T12:00:00Z'),
        missKm, missLd: missKm / LUNAR_KM, speedKms: speed, sizeMinM: lo, sizeMaxM: hi,
        hazardous: o.is_potentially_hazardous_asteroid === true, page: safeUrl(o.nasa_jpl_url),
      });
    }
  }
  return out.sort((a, b) => a.missKm - b.missKm);
}
export const neoUpstream = (key: string, start: string) =>
  `${NASA_API}/neo/rest/v1/feed?${new URLSearchParams({ start_date: start, end_date: addDays(start, 6), api_key: key })}`;
export function neoSummary(list: readonly Neo[]) {
  return {
    count: list.length,
    hazardous: list.filter(n => n.hazardous).length,
    closest: list.length ? list.reduce((a, b) => (b.missKm < a.missKm ? b : a)) : null,
    biggest: list.length ? list.reduce((a, b) => (b.sizeMaxM > a.sizeMaxM ? b : a)) : null,
  };
}

/* ---------- saving to notes ---------- */
const md = (s: string) => s.replace(/([\\`*_[\]#|<>])/g, '\\$1');
export function apodNote(a: Apod): { title: string; body: string } {
  const pic = a.mediaType === 'image' && a.image ? `![${md(a.title)}](${a.image})\n\n` : a.video ? `[Watch the video](${a.video})\n\n` : '';
  return {
    title: `APOD ${a.date}: ${a.title}`,
    body: `${pic}${a.explanation}\n\n${a.copyright ? `Image credit: ${a.copyright}\n\n` : ''}Source: [NASA Astronomy Picture of the Day](${a.page}) #apod`,
  };
}
const round = (n: number, d = 0) => n.toLocaleString('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d });
export function neoNote(list: readonly Neo[], start: string): { title: string; body: string } {
  const s = neoSummary(list);
  const rows = list.slice(0, 40).map(n => `| ${md(n.name)} | ${n.date} | ${round(n.missLd, 1)} | ${round(n.missKm)} | ${round(n.speedKms, 1)} | ${round(n.sizeMinM)}–${round(n.sizeMaxM)} | ${n.hazardous ? 'yes' : ''} |`);
  return {
    title: `Asteroids passing Earth, week of ${start}`,
    body: `${s.count} asteroids pass Earth between ${start} and ${addDays(start, 6)}${s.hazardous ? `, ${s.hazardous} of them flagged potentially hazardous` : ''}. Closest first; 1 LD is the Moon's distance (${round(LUNAR_KM)} km).\n\n`
      + `| Name | Date | Miss (LD) | Miss (km) | Speed (km/s) | Size (m) | Hazardous |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n\n`
      + `Source: NASA NeoWs (JPL close-approach data) #asteroids`,
  };
}
