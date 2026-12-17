// Notes folder ("vault"): each note is a .md file in a folder the user picks, kept in step with the
// app by src/lib/vault-sync.ts. Uses the File System Access API (Chrome, Edge, Opera, Chrome on
// Android). The folder is remembered in IndexedDB; the browser may ask again for permission after a
// restart, which needs a click ("Reconnect"). Loaded on demand, only where the API exists.
import { reconcile, type VNote, type VState, type VFile } from '../lib/vault-sync';

type Dir = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
  queryPermission(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(o: { mode: 'readwrite' }): Promise<PermissionState>;
};
export type VaultState = 'off' | 'working' | 'ready' | 'needs-permission' | 'error';
export interface VaultStatus { state: VaultState; folder?: string; detail?: string; at?: number }
export interface VaultHooks {
  getNotes(): VNote[];
  /** Replace the notes after a sync. `removed` are notes whose files were deleted outside the app. */
  setNotes(notes: VNote[], info: { added: number; updated: number; removed: string[]; conflicts: { title: string; copy: string }[]; first: boolean }): void;
  onStatus(s: VaultStatus): void;
  newId(): string;
  loadState(): VState;
  saveState(s: VState | null): void;
}

/* ---------- the folder handle, kept in IndexedDB (it can't go in localStorage) ---------- */
function idb<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('astronotes', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('handles');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('handles', mode), req = op(tx.objectStore('handles'));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => open.result.close();
    };
  });
}
const saveHandle = (h: Dir) => idb('readwrite', s => s.put(h, 'vault'));
const loadHandle = () => idb<Dir | undefined>('readonly', s => s.get('vault'));
const clearHandle = () => idb('readwrite', s => s.delete('vault'));

/* ---------- reading and writing files ---------- */
export const LIMITS = { files: 5000, bytes: 2_000_000, depth: 8 };
const skipName = (name: string) => name.startsWith('.') || name === 'node_modules';

/** Every .md file in the folder and its subfolders (not hidden ones like .obsidian, .git, .trash).
 *  Files unchanged since the last sync are listed without reading them. */
async function scan(root: Dir, state: VState): Promise<{ files: VFile[]; skipped: string[] }> {
  const known = new Map(Object.values(state).map(s => [s.path.toLowerCase(), s.mtime]));
  const files: VFile[] = [], skipped: string[] = [];
  const walk = async (dir: Dir, prefix: string, depth: number) => {
    if (depth > LIMITS.depth) return;
    for await (const [name, h] of dir.entries()) {
      if (skipName(name)) continue;
      const path = prefix + name;
      if (h.kind === 'directory') { await walk(h as Dir, path + '/', depth + 1); continue; }
      if (!/\.md$/i.test(name)) continue;
      const file = await (h as FileSystemFileHandle).getFile();
      if (files.length >= LIMITS.files || file.size > LIMITS.bytes) { skipped.push(path); continue; }
      const unchanged = known.get(path.toLowerCase()) === file.lastModified;
      files.push({ path, mtime: file.lastModified, text: unchanged ? null : await file.text() });
    }
  };
  await walk(root, '', 0);
  return { files, skipped };
}
async function parentOf(root: Dir, path: string, create: boolean): Promise<[Dir, string]> {
  const parts = path.split('/'), name = parts.pop()!;
  let dir = root;
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create }) as Dir;
  return [dir, name];
}
async function writeFile(root: Dir, path: string, text: string): Promise<number> {
  const [dir, name] = await parentOf(root, path, true);
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(text); await w.close();
  return (await fh.getFile()).lastModified;
}
async function removeFile(root: Dir, path: string) {
  try { const [dir, name] = await parentOf(root, path, false); await dir.removeEntry(name); }
  catch (e) { if ((e as DOMException).name !== 'NotFoundError') throw e; }
}
/** Deleting a note never destroys the file: it goes to .trash in the folder (as in Obsidian). */
async function trashFile(root: Dir, path: string) {
  let text: string;
  try { const [dir, name] = await parentOf(root, path, false); text = await (await (await dir.getFileHandle(name)).getFile()).text(); }
  catch { return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeFile(root, `.trash/${path.replace(/\.md$/i, '')} ${stamp}.md`, text);
  await removeFile(root, path);
}

/* ---------- the controller ---------- */
export class Vault {
  private handle: Dir | null = null;
  private running = false; private again = false; private soonTimer = 0; private pollTimer = 0;
  status: VaultStatus = { state: 'off' };

  constructor(private hooks: VaultHooks) {
    addEventListener('focus', () => this.sync());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.sync(); });
  }

  get folder() { return this.handle?.name ?? ''; }
  private set(s: VaultStatus) { this.status = s; this.hooks.onStatus(s); }

  /** At start-up: reopen the folder used last time, if any. */
  async restore() {
    let h: Dir | undefined;
    try { h = await loadHandle(); } catch { return; }
    if (!h) return;
    this.handle = h;
    if (await h.queryPermission({ mode: 'readwrite' }) === 'granted') await this.sync();
    else this.set({ state: 'needs-permission', folder: h.name });
  }
  /** "Open a folder…": the browser asks which folder and for permission to edit it. */
  async open() {
    const pick = (window as unknown as { showDirectoryPicker(o: object): Promise<Dir> }).showDirectoryPicker;
    const h = await pick({ id: 'astronotes-vault', mode: 'readwrite' });
    this.handle = h;
    this.hooks.saveState(null);
    try { await saveHandle(h); } catch { /* not remembered: works for this visit */ }
    await this.sync(true);
  }
  /** After a browser restart: one click to allow the folder again. */
  async reconnect() {
    if (!this.handle) return;
    if (await this.handle.requestPermission({ mode: 'readwrite' }) === 'granted') await this.sync();
    else this.set({ state: 'needs-permission', folder: this.handle.name });
  }
  /** Stop using the folder. Its files are left as they are; the notes stay in this browser too. */
  async close() {
    clearTimeout(this.soonTimer); clearInterval(this.pollTimer);
    this.handle = null; this.hooks.saveState(null);
    try { await clearHandle(); } catch { /* nothing remembered */ }
    this.set({ state: 'off' });
  }
  /** Sync shortly after a change (several quick saves become one). */
  soon() { clearTimeout(this.soonTimer); if (this.handle) this.soonTimer = window.setTimeout(() => this.sync(), 300); }

  async sync(first = false): Promise<void> {
    const h = this.handle;
    if (!h) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      // Only one tab at a time works on the folder.
      const run = () => this.syncOnce(h, first);
      if (navigator.locks) await navigator.locks.request('astronotes-vault', run); else await run();
    } finally {
      this.running = false;
      if (this.again && this.handle) { this.again = false; this.soon(); }
    }
  }

  private async syncOnce(h: Dir, first: boolean) {
    if (await h.queryPermission({ mode: 'readwrite' }) !== 'granted') { this.set({ state: 'needs-permission', folder: h.name }); return; }
    try {
      const state = first ? {} : this.hooks.loadState();
      const local = this.hooks.getNotes();
      const snapshot = new Map(local.map(n => [n.id, n.title + '\u0000' + n.body]));
      const { files, skipped } = await scan(h, state);
      const plan = reconcile({ local, files, state, newId: this.hooks.newId });
      if (plan.writes.length || plan.removes.length || plan.trash.length) this.set({ ...this.status, state: 'working', folder: h.name });
      for (const w of plan.writes) plan.state[w.id].mtime = await writeFile(h, w.path, w.text);
      for (const p of plan.removes) await removeFile(h, p);
      for (const p of plan.trash) await trashFile(h, p);
      this.hooks.saveState(plan.state);

      // Notes edited or deleted while this ran win over what the folder had; sync again for them.
      const now = this.hooks.getNotes(), nowIds = new Set(now.map(n => n.id));
      const touched = now.filter(n => snapshot.get(n.id) !== n.title + '\u0000' + n.body);
      const deleted = new Set([...snapshot.keys()].filter(id => !nowIds.has(id)));
      if (touched.length || deleted.size) this.again = true;
      const touchedIds = new Set(touched.map(n => n.id));
      const notes = [...plan.notes.filter(n => !touchedIds.has(n.id) && !deleted.has(n.id)), ...touched];
      const removed = local.filter(n => !n.sample && !plan.notes.some(p => p.id === n.id) && !deleted.has(n.id)).map(n => n.id);
      const changed = plan.added || plan.updated || removed.length || plan.conflicts.length || first || local.length !== plan.notes.length;
      if (changed) this.hooks.setNotes(notes, { added: plan.added, updated: plan.updated, removed, conflicts: plan.conflicts, first });
      this.set({ state: 'ready', folder: h.name, at: Date.now(), detail: skipped.length ? `${skipped.length} file${skipped.length === 1 ? ' was' : 's were'} too big or too many to open` : '' });
      if (!this.pollTimer) this.pollTimer = window.setInterval(() => { if (document.visibilityState === 'visible') this.sync(); }, 4000);
    } catch (e) {
      const err = e as DOMException;
      const why = err.name === 'NotAllowedError' ? 'permission was withdrawn' : err.name === 'NotFoundError' ? 'the folder was moved or deleted' : err.name === 'QuotaExceededError' ? 'the disk is full' : err.message || String(e);
      if (err.name === 'NotAllowedError') this.set({ state: 'needs-permission', folder: h.name });
      else this.set({ state: 'error', folder: h.name, detail: why });
    }
  }
}
