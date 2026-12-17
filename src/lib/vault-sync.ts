// Keeping AstroNotes and a folder of .md files in step. Pure logic: it is given the app's notes, the
// folder's files and a record of what both looked like at the last sync, and returns a plan (new note
// list, files to write, move to .trash or remove). src/vault/vault.ts carries out the plan on disk.
//
// Rules, per note (same spirit as Drive sync, src/../public/sync-core.js):
//   only the app changed          -> write the file (renaming it if the title changed)
//   only the file changed         -> update the note (an edit made in Zed, Obsidian, ...)
//   both changed differently      -> the newer edit stays; the other is kept as "… (conflict copy)"
//   file gone, note unchanged     -> it was deleted or moved outside: remove the note
//   note deleted in the app       -> move the file to .trash (unless it was edited since)
//   new file in the folder        -> new note, titled by its file name, in the folder of its subfolder
//   note moved to another folder  -> its file moves to that subfolder (v2 milestone 9)
// Untouched sample notes are never written into someone's folder.

import { normFolder, folderOfPath } from './organize';

export interface VNote { id: string; title: string; body: string; updated: number; sample?: boolean; folder?: string }
/** A .md file in the folder. `text` is null when it wasn't read because it hasn't changed. */
export interface VFile { path: string; mtime: number; text: string | null }
/** What each synced note looked like last time: where its file is, its title, body hash and file time. */
export type VState = Record<string, { path: string; title: string; hash: string; mtime: number; trashed?: number }>;
/** How long a note deleted in the app is remembered, so Undo puts its file back where it was. */
export const TRASH_MEMORY = 10 * 60_000;
export interface Plan {
  notes: VNote[];
  writes: { id: string; path: string; text: string }[];
  trash: string[];            // deleted in the app: move to .trash
  removes: string[];          // old names after a rename: delete
  state: VState;              // mtimes of written files are filled in after writing
  conflicts: { title: string; copy: string }[];
  added: number; updated: number; removed: number;
}

export const hashText = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + ':' + s.length; };
const lower = (p: string) => p.toLowerCase();
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
export const CONFLICT = ' (conflict copy)';

/** A file name that is safe on Windows, macOS, Linux and Android for a note title. */
export function fileNameFor(title: string): string {
  let s = title.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[.\s-]+/, '').replace(/[.\s]+$/, '');            // no hidden (.x) names, no trailing dots or spaces
  if (!s) s = 'Untitled note';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += '_';          // reserved on Windows
  const chars = Array.from(s);
  if (chars.length > 120) s = chars.slice(0, 120).join('').trim();
  return s + '.md';
}
/** `dir + name`, numbered " (2)", " (3)"… if that path (ignoring case) is taken. */
export function uniquePath(dir: string, name: string, taken: Set<string>): string {
  const base = name.replace(/\.md$/i, '');
  let p = dir + name, k = 2;
  while (taken.has(lower(p))) p = `${dir}${base} (${k++}).md`;
  return p;
}
/** The note title for a file: its name without .md. */
export const titleFromPath = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.md$/i, '');

export function reconcile(o: { local: VNote[]; files: VFile[]; state: VState; newId: () => string; now?: number }): Plan {
  const { files, newId } = o, now = o.now ?? Date.now();
  const state: VState = {};
  const plan: Plan = { notes: [], writes: [], trash: [], removes: [], state, conflicts: [], added: 0, updated: 0, removed: 0 };
  const byPath = new Map(files.map(f => [lower(f.path), f]));
  const claimed = new Set<string>();                    // files that belong to a note
  const taken = new Set(files.map(f => lower(f.path))); // paths in use, for picking new names
  const titles = new Set<string>();
  const local = o.local.filter(n => !(n.sample && !o.state[n.id]));   // untouched samples stay out of folders
  local.forEach(n => titles.add(n.title.toLowerCase()));
  const uniqueTitle = (t: string) => { let s = t, k = 2; while (titles.has(s.toLowerCase())) s = `${t} (${k++})`; titles.add(s.toLowerCase()); return s; };
  const write = (n: VNote, path: string) => { plan.writes.push({ id: n.id, path, text: n.body }); taken.add(lower(path)); state[n.id] = { path, title: n.title, hash: hashText(n.body), mtime: 0 }; };
  const keep = (n: VNote, f: VFile) => { state[n.id] = { path: f.path, title: n.title, hash: hashText(f.text ?? n.body), mtime: f.mtime }; };
  /** A note's subfolder in the vault: its folder, cleaned, with a trailing slash ('' for the top). */
  const dirFor = (n: VNote) => { const f = normFolder(n.folder); return f ? f + '/' : ''; };
  const sameDir = (a: string, b: string) => normFolder(a).toLowerCase() === normFolder(b).toLowerCase();
  const pathFor = (n: VNote, from?: string) => {
    const dir = dirFor(n), want = dir + fileNameFor(n.title);
    if (from && lower(want) === lower(from)) return from;
    if (from) taken.delete(lower(from));
    const p = uniquePath(dir, fileNameFor(n.title), taken);
    if (from) taken.add(lower(from));
    return p;
  };
  const copyOf = (n: VNote, body: string, updated: number, dir: string) => {
    const c: VNote = { id: newId(), title: uniqueTitle(n.title + CONFLICT), body, updated, ...(n.folder ? { folder: n.folder } : {}) };
    plan.notes.push(c);
    write(c, uniquePath(dir, fileNameFor(c.title), taken));
    plan.conflicts.push({ title: n.title, copy: c.title });
  };

  // Pass 1: notes already linked to a file claim it first.
  const fresh: VNote[] = [];
  for (const n0 of local) {
    const n = { ...n0 }; delete n.sample;
    const st = o.state[n.id], f = st ? byPath.get(lower(st.path)) : undefined;
    if (!st) { fresh.push(n); continue; }
    if (n.folder === undefined) { const d = folderOfPath(st.path); if (d) n.folder = d; }   // notes from before folders
    if (!f && st.trashed) {                               // deleted here, then Undo: back where it was
      write(n, uniquePath(dirFor(n), fileNameFor(n.title), taken)); plan.notes.push(n);
      continue;
    }
    if (!f) {
      // The file is gone. If the note wasn't edited since the last sync, it was deleted or moved
      // outside the app: remove it here too. Otherwise keep the edit and write the file again.
      if (hashText(n.body) === st.hash && n.title === st.title) { plan.removed++; continue; }
      write(n, uniquePath(dirFor(n), fileNameFor(n.title), taken)); plan.notes.push(n);
      continue;
    }
    claimed.add(lower(f.path));
    const fileChanged = f.text !== null && hashText(f.text) !== st.hash;   // a new time alone is not a change
    const bodyChanged = hashText(n.body) !== st.hash, titleChanged = n.title !== st.title;
    let writeBody = false;
    if (fileChanged && bodyChanged && f.text !== n.body) {
      if (f.mtime > n.updated) { copyOf(n, n.body, n.updated, dirOf(f.path)); n.body = f.text!; n.updated = f.mtime; plan.updated++; }
      else { copyOf(n, f.text!, f.mtime, dirOf(f.path)); writeBody = true; }
    } else if (fileChanged) { n.body = f.text!; n.updated = f.mtime; plan.updated++; }
    else if (bodyChanged) writeBody = true;
    const moved = !sameDir(n.folder ?? '', dirOf(f.path));
    const target = titleChanged || moved ? pathFor(n, f.path) : f.path;
    if (target !== f.path) { plan.removes.push(f.path); write(n, target); }
    else if (writeBody) write(n, f.path);
    else state[n.id] = { path: f.path, title: n.title, hash: hashText(n.body), mtime: f.mtime };
    plan.notes.push(n);
  }

  // Pass 2: notes not in the folder yet. A file of the same name with the same text is the same note;
  // a different one keeps its name, and the app's note is saved beside it.
  for (const n of fresh) {
    const dir = dirFor(n), name = dir + fileNameFor(n.title), same = byPath.get(lower(name));
    if (same && !claimed.has(lower(name)) && same.text === n.body) { claimed.add(lower(name)); keep(n, same); plan.notes.push(n); continue; }
    if (same && !claimed.has(lower(name))) { titles.delete(n.title.toLowerCase()); n.title = uniqueTitle(n.title + ' (from this browser)'); }
    write(n, uniquePath(dir, fileNameFor(n.title), taken)); plan.notes.push(n);
  }

  // Files no note claimed: deleted in the app (move to .trash), or new in the folder (import).
  const deletedHere = new Map(Object.entries(o.state).filter(([id, s]) => !s.trashed && !local.some(n => n.id === id)).map(([id, s]) => [lower(s.path), { id, s }]));
  for (const f of files) {
    const key = lower(f.path);
    if (claimed.has(key)) continue;
    const gone = deletedHere.get(key);
    if (gone && (f.mtime === gone.s.mtime || (f.text !== null && hashText(f.text) === gone.s.hash))) { plan.trash.push(f.path); state[gone.id] = { ...gone.s, trashed: now }; continue; }
    if (f.text === null) continue;                       // unread and unchanged: nothing to import
    const folder = folderOfPath(f.path);
    const n: VNote = { id: gone ? gone.id : newId(), title: uniqueTitle(titleFromPath(f.path)), body: f.text, updated: f.mtime, ...(folder ? { folder } : {}) };
    state[n.id] = { path: f.path, title: n.title, hash: hashText(f.text), mtime: f.mtime };
    plan.notes.push(n); plan.added++;
  }
  for (const [id, s] of Object.entries(o.state)) if (s.trashed && !state[id] && now - s.trashed < TRASH_MEMORY) state[id] = s;
  plan.notes.sort((a, b) => b.updated - a.updated);
  return plan;
}
