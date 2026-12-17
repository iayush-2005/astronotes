// Auto-sort (v2 milestone 10): suggests a folder and tags for a note, on the device, with no AI
// service. Each note becomes a weighted bag of words (TF-IDF: words common in this note but rare
// across all notes count most; title words, tags and links count extra). A folder's score is how
// close the note is to the notes already in it, plus a bonus for links between them. A folder is
// suggested only when it clearly wins; that "clear win" is also what lets the app file a note
// automatically.
import { tagsOf, linksOf, stripCode } from './markdown';
import { normFolder } from './organize';

export interface SNote { id: string; title: string; body: string; updated: number; folder?: string }

export const INBOX = 'Inbox';
/** Folders that are never suggested as a home: the Inbox itself, daily notes and templates. */
const SPECIAL = /^(inbox|daily|templates)(\/|$)/i;

const STOP = new Set(('a about above after again against all also am an and any are as at be because been before being below between both but by can did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who whom why will with you your yours would could shall may might must one two three get got make made like use used using also via per etc note notes').split(' '));

/** Words of a text: lower case, accents removed, no stop words, a light plural/-ing/-ed trim. */
export function words(text: string): string[] {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ').split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
}
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es') && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

/** Term counts for a note: body words once, title words three times, tags and links as their own terms. */
function terms(n: SNote): Map<string, number> {
  const m = new Map<string, number>(), add = (t: string, k: number) => m.set(t, (m.get(t) || 0) + k);
  for (const w of words(stripCode(n.body).replace(/\[\[[^\]]*\]\]/g, ' ').replace(/(^|\s)#[a-z][\w-]*/gi, ' '))) add(w, 1);
  for (const w of words(n.title)) add(w, 3);
  for (const t of tagsOf(n.body)) add('#' + t, 3);
  for (const l of linksOf(n.body)) add('[[' + l, 2);
  return m;
}

type Vec = Map<string, number>;
const norm = (v: Vec) => Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1;
function cosine(a: Vec, b: Vec): number {
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, x] of s) { const y = l.get(k); if (y) dot += x * y; }
  return dot / (norm(a) * norm(b));
}

/** TF-IDF vectors for a set of notes, cached by id + last edit so re-asking is cheap. */
export class Index {
  private cache = new Map<string, { at: number; title: string; t: Map<string, number> }>();
  private vecs = new Map<string, Vec>();
  private notes: SNote[] = [];
  update(notes: SNote[]): this {
    this.notes = notes;
    const df = new Map<string, number>(), live = new Set<string>();
    for (const n of notes) {
      live.add(n.id);
      let c = this.cache.get(n.id);
      if (!c || c.at !== n.updated || c.title !== n.title) { c = { at: n.updated, title: n.title, t: terms(n) }; this.cache.set(n.id, c); }
      for (const k of c.t.keys()) df.set(k, (df.get(k) || 0) + 1);
    }
    for (const id of [...this.cache.keys()]) if (!live.has(id)) this.cache.delete(id);
    const N = notes.length;
    this.vecs = new Map();
    for (const n of notes) {
      const v: Vec = new Map();
      for (const [k, tf] of this.cache.get(n.id)!.t) v.set(k, (1 + Math.log(tf)) * (Math.log((N + 1) / (df.get(k)! + 1)) + 1));
      this.vecs.set(n.id, v);
    }
    return this;
  }
  similar(id: string): { note: SNote; score: number }[] {
    const v = this.vecs.get(id); if (!v) return [];
    return this.notes.filter(n => n.id !== id).map(n => ({ note: n, score: cosine(v, this.vecs.get(n.id)!) })).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  }
}

export interface Suggestion {
  folder: string | null;        // the suggested home, or null if none clearly fits
  score: number;
  sure: boolean;                // a clear win: safe to file automatically
  because: string[];            // the titles of the closest notes in that folder
  linked: string[];             // notes in that folder this note links to, or is linked from
  others: { folder: string; score: number }[];   // runners-up, best first
  tags: string[];               // tags used by similar notes that this note lacks (up to 3)
}

/** Thresholds, tuned on the tests' sample notes. To be suggested, a folder must score at least MIN_SCORE
 *  and be clearly ahead of the runner-up (by MIN_LEAD, and at least LEAD_RATIO times its score). To be
 *  filed automatically it must also reach SURE_SCORE and be SURE_RATIO times the runner-up. */
export const MIN_SCORE = 0.08, MIN_LEAD = 0.04, LEAD_RATIO = 1.8, SURE_SCORE = 0.1, SURE_RATIO = 2.5;

export function suggest(index: Index, notes: SNote[], id: string): Suggestion {
  const me = notes.find(n => n.id === id);
  const empty: Suggestion = { folder: null, score: 0, sure: false, because: [], linked: [], others: [], tags: [] };
  if (!me) return empty;
  const sims = index.similar(id), simOf = new Map(sims.map(s => [s.note.id, s.score]));
  const myLinks = new Set(linksOf(me.body)), myTitle = me.title.toLowerCase();
  const byFolder = new Map<string, SNote[]>();
  for (const n of notes) {
    const f = normFolder(n.folder);
    if (n.id === id || !f || SPECIAL.test(f)) continue;
    const k = f.toLowerCase(); (byFolder.get(k) || byFolder.set(k, []).get(k)!).push(n);
  }
  const scored = [...byFolder.values()].map(members => {
    const ranked = members.map(n => ({ n, s: simOf.get(n.id) || 0 })).sort((a, b) => b.s - a.s);
    const top = ranked.slice(0, 2), base = top.reduce((s, x) => s + x.s, 0) / top.length;
    const linked = members.filter(n => myLinks.has(n.title.toLowerCase()) || linksOf(n.body).includes(myTitle)).map(n => n.title);
    return { folder: normFolder(members[0].folder), score: base + Math.min(0.3, 0.15 * linked.length), because: ranked.filter(x => x.s > 0.05).slice(0, 2).map(x => x.n.title), linked };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0], next = scored[1]?.score ?? 0;
  const ok = !!best && best.score >= MIN_SCORE && best.score - next >= MIN_LEAD && best.score >= LEAD_RATIO * next;
  // Tags: weighted votes from the closest notes, skipping tags this note already has.
  const have = new Set(tagsOf(me.body)), votes = new Map<string, number>();
  for (const s of sims.slice(0, 6)) if (s.score >= 0.1) for (const t of tagsOf(s.note.body)) if (!have.has(t)) votes.set(t, (votes.get(t) || 0) + s.score);
  const tags = [...votes].filter(([, w]) => w >= 0.15).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([t]) => t);
  return {
    folder: ok ? best.folder : null, score: best?.score ?? 0, sure: ok && best.score >= SURE_SCORE && best.score >= SURE_RATIO * next && words(me.body).length >= 6,
    because: ok ? best.because : [], linked: ok ? best.linked : [],
    others: scored.slice(ok ? 1 : 0, 4).filter(x => x.score >= MIN_SCORE / 2).map(x => ({ folder: x.folder, score: x.score })), tags,
  };
}

/** Adds tags to the end of a note's text, on a line of their own (or the existing last tag line). */
export function addTags(body: string, tags: string[]): string {
  const have = new Set(tagsOf(body)), add = tags.map(t => t.toLowerCase()).filter(t => /^[a-z][\w-]*$/.test(t) && !have.has(t));
  if (!add.length) return body;
  const lines = body.replace(/\s+$/, '').split('\n'), last = lines[lines.length - 1] ?? '';
  const tagLine = /^(\s*#[a-z][\w-]*)+\s*$/i.test(last) && last.trim() !== '';
  if (tagLine) lines[lines.length - 1] = last.trimEnd() + ' ' + add.map(t => '#' + t).join(' ');
  else lines.push('', add.map(t => '#' + t).join(' '));
  return lines.join('\n').replace(/^\n+/, '') + '\n';
}
