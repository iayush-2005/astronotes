// AI search (v2 milestone 11), the pure part: how notes are cut into passages, how passages are
// keyed so only changed ones are embedded again, and how results are ranked. The model itself runs
// in a Web Worker (src/ai/worker.ts); vectors are kept in IndexedDB (src/ai/ai.ts).
import { stripCode } from './markdown';

export interface MNote { id: string; title: string; body: string; updated: number }
export interface Passage { noteId: string; key: string; text: string }

/** The model reads at most ~256 word pieces; passages of about 700 characters stay inside that. */
export const PASSAGE_CHARS = 700, MAX_PASSAGES = 6;

/** Readable text of a note for the model: no code, link brackets, embeds or Markdown marks. */
export function plain(body: string): string {
  return stripCode(body)
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/[*_~`|]+/g, ' ')
    .replace(/[ \t]+/g, ' ').trim();
}

/**
 * Passages for a note. Each starts with the title, so a passage knows what it is about. Paragraphs
 * are packed up to PASSAGE_CHARS; a very long paragraph is cut at sentence ends. Long notes keep their
 * first MAX_PASSAGES passages.
 */
export function passages(n: MNote): Passage[] {
  const head = n.title.trim(), text = plain(n.body);
  const paras = text.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const pieces: string[] = [];
  for (const p of paras) {
    if (p.length <= PASSAGE_CHARS) { pieces.push(p); continue; }
    let cur = '';
    for (const s of p.match(/[^.!?]+[.!?]*\s*/g) || [p]) {
      if (cur && cur.length + s.length > PASSAGE_CHARS) { pieces.push(cur.trim()); cur = ''; }
      cur += s.length > PASSAGE_CHARS ? s.slice(0, PASSAGE_CHARS) : s;
    }
    if (cur.trim()) pieces.push(cur.trim());
  }
  const out: string[] = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && cur.length + p.length + 1 > PASSAGE_CHARS) { out.push(cur); cur = ''; }
    cur = cur ? cur + '\n' + p : p;
  }
  if (cur) out.push(cur);
  if (!out.length) out.push('');
  return out.slice(0, MAX_PASSAGES).map(t => {
    const full = t ? `${head}\n${t}` : head;
    return { noteId: n.id, key: hashKey(full), text: full };
  });
}

/** A short, stable key for a passage's text (FNV-1a, 2 x 32 bits): same text, same key, no re-embedding. */
export function hashKey(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (i & 0xff), 0x85ebca6b) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

/** Vectors from the model are normalised, so the dot product is the cosine similarity. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export interface Hit { id: string; score: number; meaning: number; words: number; passage: string }

/** Below this similarity a passage is not "about" the question (all-MiniLM-L6-v2 on short notes). */
export const MEANING_FLOOR = 0.28;

/**
 * Ranks notes for a query: the best passage's similarity (meaning), blended with a keyword score so
 * exact words still win ties. Notes neither close in meaning nor containing the words are left out.
 */
export function rank(query: Float32Array, vecs: Map<string, { noteId: string; vec: Float32Array; text: string }>, keyword: Map<string, number>, limit = 20): Hit[] {
  const best = new Map<string, { m: number; text: string }>();
  for (const v of vecs.values()) {
    const m = dot(query, v.vec), cur = best.get(v.noteId);
    if (!cur || m > cur.m) best.set(v.noteId, { m, text: v.text });
  }
  const ids = new Set([...best.keys(), ...keyword.keys()]);
  const out: Hit[] = [];
  for (const id of ids) {
    const m = best.get(id)?.m ?? 0, w = keyword.get(id) ?? 0;
    if (m < MEANING_FLOOR && w <= 0) continue;
    out.push({ id, meaning: m, words: w, score: 0.75 * Math.max(0, m) + 0.25 * Math.min(1, w), passage: best.get(id)?.text ?? '' });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Notes closest in meaning to a note (its passages' average vector), for "Related notes". */
export function related(noteId: string, vecs: Map<string, { noteId: string; vec: Float32Array }>, limit = 5, floor = 0.42): { id: string; score: number }[] {
  const mine = [...vecs.values()].filter(v => v.noteId === noteId).map(v => v.vec);
  if (!mine.length) return [];
  const centre = new Float32Array(mine[0].length);
  for (const v of mine) for (let i = 0; i < v.length; i++) centre[i] += v[i];
  const len = Math.hypot(...centre) || 1;
  for (let i = 0; i < centre.length; i++) centre[i] /= len;
  const best = new Map<string, number>();
  for (const v of vecs.values()) {
    if (v.noteId === noteId) continue;
    const s = dot(centre, v.vec);
    if (s > (best.get(v.noteId) ?? -1)) best.set(v.noteId, s);
  }
  return [...best].filter(([, s]) => s >= floor).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id, score]) => ({ id, score }));
}
