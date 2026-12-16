// Search for the quick switcher, the command palette and full-text search. Pure functions (no DOM),
// unit-tested in search.test.ts. Results carry character ranges; the caller escapes text and wraps
// those ranges in <mark>, so note content never becomes HTML here.

export type Range = [from: number, to: number];

/** Lower-case and strip accents, keeping every character in place so ranges still line up. */
const fold = (s: string) => s.toLowerCase().replace(/[à-ÿ]/g, c => c.normalize('NFD')[0] || c);

/**
 * Fuzzy match: every query character must appear in order. Scores favour consecutive runs, word
 * starts and an early first match, so "kplaw" ranks "Kepler's laws" high. Null when it doesn't match.
 */
export function fuzzy(query: string, text: string): { score: number; ranges: Range[] } | null {
  const q = fold(query).replace(/\s+/g, ''), t = fold(text);
  if (!q) return { score: 0, ranges: [] };
  let score = 0, ti = 0, prev = -2;
  const hits: number[] = [];
  const isStart = (i: number) => i === 0 || /[\s\-_'’.,:;()/[\]]/.test(t[i - 1]);
  const fits = (from: number, k: number) => { for (let i = k; i < q.length; i++) { from = t.indexOf(q[i], from); if (from < 0) return false; from++; } return true; };
  for (let k = 0; k < q.length; k++) {
    const ch = q[k];
    // Prefer continuing a run, then the start of a word (if the rest still fits), then the first one.
    let at = t[prev + 1] === ch && prev + 1 >= ti ? prev + 1 : -1;
    if (at < 0) for (let i = t.indexOf(ch, ti); i >= 0; i = t.indexOf(ch, i + 1)) if (isStart(i) && fits(i + 1, k + 1)) { at = i; break; }
    if (at < 0) at = t.indexOf(ch, ti);
    if (at < 0) return null;
    const wordStart = isStart(at);
    score += 1 + (at === prev + 1 ? 5 : 0) + (wordStart ? 4 : 0) - Math.min(3, (at - ti) * 0.1);
    hits.push(at); prev = at; ti = at + 1;
  }
  score -= hits[0] * 0.2;                       // earlier is better
  score -= (t.length - q.length) * 0.02;        // shorter titles win ties
  if (t.startsWith(q)) score += 10;
  if (t === q) score += 20;
  return { score, ranges: toRanges(hits) };
}

function toRanges(positions: number[]): Range[] {
  const out: Range[] = [];
  for (const p of positions) {
    const last = out[out.length - 1];
    if (last && last[1] === p) last[1] = p + 1; else out.push([p, p + 1]);
  }
  return out;
}

/** Rank items by fuzzy match on `key`; an empty query keeps the given order. */
export function rank<T>(items: readonly T[], query: string, key: (item: T) => string, limit = 50): { item: T; ranges: Range[] }[] {
  if (!query.trim()) return items.slice(0, limit).map(item => ({ item, ranges: [] }));
  return items.map(item => ({ item, m: fuzzy(query, key(item)) }))
    .filter((x): x is { item: T; m: { score: number; ranges: Range[] } } => x.m !== null)
    .sort((a, b) => b.m.score - a.m.score)
    .slice(0, limit)
    .map(x => ({ item: x.item, ranges: x.m.ranges }));
}

export interface Query { terms: string[]; tags: string[] }

/** Words must all appear (any order); "quoted text" must appear as written; #tag keeps notes with that tag. */
export function parseQuery(input: string): Query {
  const terms: string[] = [], tags: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    if (m[1] !== undefined) { if (m[1].trim()) terms.push(fold(m[1].trim())); continue; }
    const w = m[2];
    if (/^#[a-z][\w-]*$/i.test(w)) tags.push(w.slice(1).toLowerCase());
    else terms.push(fold(w));
  }
  return { terms, tags };
}

export interface SearchNote { id: string; title: string; body: string; updated: number; tags: string[] }
export interface Snippet { text: string; ranges: Range[]; lead: boolean; tail: boolean }
export interface Hit { id: string; title: string; titleRanges: Range[]; count: number; snippets: Snippet[] }

function findAll(hay: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < 500; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}
function mergeRanges(rs: Range[]): Range[] {
  const s = [...rs].sort((a, b) => a[0] - b[0]), out: Range[] = [];
  for (const r of s) { const l = out[out.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else out.push([r[0], r[1]]); }
  return out;
}

/**
 * Full-text search. A note matches when every term appears in its title or body and it has every
 * tag. Title hits rank first, then more matches, then the most recently edited. Each hit carries up
 * to `perNote` snippets of about `width` characters around the matches.
 */
export function searchNotes(notes: readonly SearchNote[], input: string, opts: { limit?: number; perNote?: number; width?: number } = {}): Hit[] {
  const { limit = 50, perNote = 3, width = 90 } = opts;
  const q = parseQuery(input);
  if (!q.terms.length && !q.tags.length) return [];
  const hits: (Hit & { rank: number; updated: number })[] = [];
  for (const n of notes) {
    if (q.tags.some(t => !n.tags.includes(t))) continue;
    const title = fold(n.title), body = fold(n.body);
    let ok = true, count = 0, inTitle = 0;
    const tr: Range[] = [], br: Range[] = [];
    for (const term of q.terms) {
      const a = findAll(title, term), b = findAll(body, term);
      if (!a.length && !b.length) { ok = false; break; }
      if (a.length) inTitle++;
      count += a.length + b.length;
      a.forEach(i => tr.push([i, i + term.length]));
      b.forEach(i => br.push([i, i + term.length]));
    }
    if (!ok) continue;
    hits.push({ id: n.id, title: n.title, titleRanges: mergeRanges(tr), count, snippets: snippets(n.body, mergeRanges(br), perNote, width), rank: inTitle * 1000 + Math.min(count, 999), updated: n.updated });
  }
  return hits.sort((a, b) => b.rank - a.rank || b.updated - a.updated).slice(0, limit).map(({ rank: _r, updated: _u, ...h }) => h);
}

/** Cut short windows of `body` around the match ranges, one line each, with ranges made relative. */
export function snippets(body: string, ranges: Range[], max = 3, width = 90): Snippet[] {
  const out: Snippet[] = [];
  let coveredTo = -1;
  for (const [from, to] of ranges) {
    if (out.length >= max) break;
    if (from < coveredTo) continue;
    const half = Math.max(10, Math.floor((width - (to - from)) / 2));
    let s = Math.max(0, from - half), e = Math.min(body.length, to + half);
    const nlBefore = body.lastIndexOf('\n', from - 1), nlAfter = body.indexOf('\n', to);
    if (nlBefore + 1 > s) s = nlBefore + 1;
    if (nlAfter >= 0 && nlAfter < e) e = nlAfter;
    if (s > 0 && s > nlBefore + 1) { const sp = body.indexOf(' ', s); if (sp >= 0 && sp < from) s = sp + 1; }
    if (e < body.length && e !== nlAfter) { const sp = body.lastIndexOf(' ', e); if (sp > to) e = sp; }
    const inside = ranges.filter(r => r[0] >= s && r[1] <= e).map(r => [r[0] - s, r[1] - s] as Range);
    out.push({ text: body.slice(s, e), ranges: inside, lead: s > 0 && s !== nlBefore + 1, tail: e < body.length && e !== nlAfter });
    coveredTo = e;
  }
  return out;
}

/** Escape `text` for HTML and wrap the ranges in <mark>. `esc` is the app's HTML escaper. */
export function markup(text: string, ranges: Range[], esc: (s: string) => string): string {
  let out = '', at = 0;
  const clamped = ranges.map(([a, b]) => [Math.max(0, a), Math.min(text.length, b)] as Range).filter(([a, b]) => b > a);
  for (const [a, b] of mergeRanges(clamped)) {
    if (a < at) continue;
    out += esc(text.slice(at, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
    at = b;
  }
  return out + esc(text.slice(at));
}
