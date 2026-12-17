// Organising notes (v2 milestone 9): folders, sorting, daily notes, templates and unlinked mentions.
// Pure functions, shared by the app, the notes-folder sync and the tests.

export interface ONote { id: string; title: string; body: string; updated: number; folder?: string }

/** Special folders. */
export const DAILY = 'Daily';
export const TEMPLATES = 'Templates';

/**
 * A safe folder path: parts joined by '/', no empty, '.' or '..' parts, no hidden (.x) parts, none of
 * the characters Windows refuses, each part at most 60 characters, at most 6 levels. '' is the top level.
 */
export function normFolder(f: unknown): string {
  if (typeof f !== 'string') return '';
  return f.normalize('NFC').split(/[\\/]+/)
    .map(p => p.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').replace(/[.\s]+$/, ''))
    .map(p => Array.from(p).slice(0, 60).join('').trim())
    .filter(Boolean).slice(0, 6).join('/');
}
/** The folder a file path sits in: 'A/B/note.md' -> 'A/B'. */
export const folderOfPath = (p: string) => normFolder(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** The folder's last part, for display: 'Astro/Planets' -> 'Planets'. */
export const folderName = (f: string) => f.slice(f.lastIndexOf('/') + 1);

export interface FolderNode { path: string; name: string; folders: FolderNode[]; notes: ONote[]; count: number }

/** A tree of folders (sorted by name, case-insensitive) holding the notes, sorted by `sortBy`. */
export function folderTree(notes: ONote[], extraFolders: string[] = [], sortBy: SortKey = 'recent'): FolderNode {
  const root: FolderNode = { path: '', name: '', folders: [], notes: [], count: 0 };
  const nodes = new Map<string, FolderNode>([['', root]]);
  const node = (path: string): FolderNode => {
    const key = path.toLowerCase();
    let n = nodes.get(key);
    if (n) return n;
    const parent = node(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
    n = { path, name: folderName(path), folders: [], notes: [], count: 0 };
    nodes.set(key, n); parent.folders.push(n);
    return n;
  };
  for (const f of extraFolders) { const p = normFolder(f); if (p) node(p); }
  for (const n of notes) node(normFolder(n.folder)).notes.push(n);
  const finish = (n: FolderNode): number => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    n.notes = sortNotes(n.notes, sortBy);
    n.count = n.notes.length + n.folders.reduce((s, f) => s + finish(f), 0);
    return n.count;
  };
  finish(root);
  return root;
}

/** Every folder path in use, parents included, sorted. */
export function allFolders(notes: ONote[], extra: string[] = []): string[] {
  const out = new Map<string, string>();
  const add = (p: string) => { for (let i = p.indexOf('/'); ; i = p.indexOf('/', i + 1)) { const part = i < 0 ? p : p.slice(0, i); if (part && !out.has(part.toLowerCase())) out.set(part.toLowerCase(), part); if (i < 0) break; } };
  for (const n of notes) add(normFolder(n.folder));
  for (const f of extra) add(normFolder(f));
  return [...out.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
}

/** Notes moved out of a folder being deleted go to its parent; renaming moves the whole subtree. */
export function renameFolder(folder: string, from: string, to: string): string {
  const f = normFolder(folder), a = normFolder(from), b = normFolder(to);
  if (!a) return f;
  if (f.toLowerCase() === a.toLowerCase()) return b;
  if (f.toLowerCase().startsWith(a.toLowerCase() + '/')) return normFolder(b + f.slice(a.length));
  return f;
}

export type SortKey = 'recent' | 'oldest' | 'title';
export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'recent', label: 'Recently edited' }, { key: 'oldest', label: 'Oldest edited' }, { key: 'title', label: 'Title A–Z' },
];
export function sortNotes<T extends ONote>(list: T[], by: SortKey): T[] {
  const s = [...list];
  if (by === 'title') s.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }));
  else if (by === 'oldest') s.sort((a, b) => a.updated - b.updated);
  else s.sort((a, b) => b.updated - a.updated);
  return s;
}

/** The daily note's title for a day, in local time: 2026-12-17. */
export function dailyTitle(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Fills a template: {{date}} (2026-12-17), {{time}} (20:52), {{title}}, {{weekday}} (Thursday) and
 * {{longdate}} (17 December 2026). Anything else in double braces, such as {{orbit}}, is left alone,
 * so templates can still embed the orbit model and charts.
 */
export function fillTemplate(body: string, vars: { title: string; now: Date }): string {
  const d = vars.now, p = (n: number) => String(n).padStart(2, '0');
  const map: Record<string, string> = {
    date: dailyTitle(d), time: `${p(d.getHours())}:${p(d.getMinutes())}`, title: vars.title,
    weekday: d.toLocaleDateString('en-GB', { weekday: 'long' }),
    longdate: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
  };
  return body.replace(/\{\{\s*(date|time|title|weekday|longdate)\s*\}\}/gi, (_m, k: string) => map[k.toLowerCase()]);
}

export const DAILY_DEFAULT = '## {{weekday}}, {{longdate}}\n\n### Observing\n\n- [ ] \n\n### Notes\n\n';

/* ---------- unlinked mentions ---------- */

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Text that must not be touched: fenced code, inline code, wiki links, Markdown links and images, and bare URLs.
const PROTECTED = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/g;

/** Where `title` appears as plain text in `body` (whole words, any case), outside code and links. */
export function mentionRanges(body: string, title: string): [number, number][] {
  const t = title.trim();
  if (t.length < 3) return [];                             // too short to mean anything
  const blocked: [number, number][] = [];
  for (const m of body.matchAll(PROTECTED)) blocked.push([m.index!, m.index! + m[0].length]);
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escRe(t)}(?![\\p{L}\\p{N}_])`, 'giu');
  const out: [number, number][] = [];
  for (const m of body.matchAll(re)) {
    const a = m.index!, b = a + m[0].length;
    if (!blocked.some(([x, y]) => a < y && b > x)) out.push([a, b]);
  }
  return out;
}

/** Other notes that mention `target`'s title without linking to it. */
export function unlinkedMentions<T extends ONote>(notes: T[], target: ONote): { note: T; count: number; snippet: string }[] {
  const out: { note: T; count: number; snippet: string }[] = [];
  for (const n of notes) {
    if (n.id === target.id) continue;
    const r = mentionRanges(n.body, target.title);
    if (!r.length) continue;
    const [a, b] = r[0], from = Math.max(0, a - 40), to = Math.min(n.body.length, b + 40);
    const snippet = (from > 0 ? '…' : '') + n.body.slice(from, to).replace(/\s+/g, ' ').trim() + (to < n.body.length ? '…' : '');
    out.push({ note: n, count: r.length, snippet });
  }
  return out.sort((a, b) => b.count - a.count || a.note.title.localeCompare(b.note.title));
}

/** Turns the first plain mention of `title` in `body` into a [[link]] (keeping the words as written). */
export function linkFirstMention(body: string, title: string): string {
  const r = mentionRanges(body, title)[0];
  if (!r) return body;
  const said = body.slice(r[0], r[1]);
  const link = said === title ? `[[${title}]]` : `[[${title}|${said}]]`;
  return body.slice(0, r[0]) + link + body.slice(r[1]);
}
