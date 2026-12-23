// AI search on the device (v2 milestone 11): keeps a vector for each passage of each note, kept up to
// date as notes change, and answers "which notes are about this?" Loaded only when AI search is on.
import { passages, rank, related, type MNote, type Hit } from '../lib/semantic';

export type AiState = 'loading' | 'indexing' | 'ready' | 'error';
export interface AiStatus { state: AiState; loaded: number; total: number; done: number; todo: number; error?: string }
type Vec = { noteId: string; vec: Float32Array; text: string };

const DB = 'astronotes-ai', STORE = 'vectors', BATCH = 8;

function openDb(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
}
const tx = <T>(db: IDBDatabase, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void) => new Promise<T>((ok, bad) => {
  const t = db.transaction(STORE, mode), s = t.objectStore(STORE), r = f(s);
  t.oncomplete = () => ok(r ? (r as IDBRequest<T>).result : (undefined as T)); t.onerror = () => bad(t.error); t.onabort = () => bad(t.error);
});

export class AiSearch {
  status: AiStatus = { state: 'loading', loaded: 0, total: 0, done: 0, todo: 0 };
  private worker: Worker;
  private calls = new Map<number, { ok: (v: { dim: number; data: Float32Array }) => void; bad: (e: Error) => void }>();
  private next = 1;
  private db: IDBDatabase | null = null;
  private stored = new Map<string, Float32Array>();          // passage key -> vector (in IndexedDB too)
  private vecs = new Map<string, Vec>();                      // passages of the current notes
  private ready: Promise<void>;
  private pending: MNote[] | null = null;
  private running = false;

  constructor(private onStatus: (s: AiStatus) => void, base: string) {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'astronotes-ai' });
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { this.set({ loaded: m.loaded, total: m.total }); return; }
      const c = this.calls.get(m.id); if (!c) return;
      this.calls.delete(m.id);
      m.ok ? c.ok(m) : c.bad(new Error(m.error));
    };
    this.worker.onerror = e => this.fail(e.message || 'The AI worker stopped.');
    this.ready = (async () => {
      try { this.db = await openDb(); await this.loadStored(); } catch { this.db = null; }   // no IndexedDB: vectors live in memory only
      await this.call({ type: 'init', base });
    })();
    this.ready.then(() => this.set({ state: 'indexing' }), err => this.fail(err.message));
  }

  private set(p: Partial<AiStatus>) { this.status = { ...this.status, ...p }; this.onStatus(this.status); }
  private fail(msg: string) { this.set({ state: 'error', error: msg }); }
  private call(msg: object): Promise<{ dim: number; data: Float32Array }> {
    const id = this.next++;
    return new Promise((ok, bad) => { this.calls.set(id, { ok, bad }); this.worker.postMessage({ id, ...msg }); });
  }
  private async loadStored() {
    if (!this.db) return;
    const keys = await tx<IDBValidKey[]>(this.db, 'readonly', s => s.getAllKeys());
    const vals = await tx<Float32Array[]>(this.db, 'readonly', s => s.getAll());
    keys.forEach((k, i) => { if (vals[i] instanceof Float32Array) this.stored.set(String(k), vals[i]); });
  }
  async embed(texts: string[]): Promise<Float32Array[]> {
    await this.ready;
    const { dim, data } = await this.call({ type: 'embed', texts });
    return texts.map((_, i) => data.subarray(i * dim, (i + 1) * dim));
  }

  /** Bring the vectors in line with the notes: embed new or changed passages, forget removed ones. */
  sync(notes: MNote[]): void {
    this.pending = notes;
    if (!this.running) void this.drain();
  }
  private async drain() {
    this.running = true;
    try {
      await this.ready;
      while (this.pending) {
        const notes = this.pending; this.pending = null;
        const want = new Map<string, { noteId: string; text: string }>();
        for (const n of notes) for (const p of passages(n)) want.set(p.key, { noteId: p.noteId, text: p.text });
        const todo = [...want].filter(([k]) => !this.stored.has(k));
        this.set({ state: 'indexing', done: 0, todo: todo.length });
        for (let i = 0; i < todo.length && !this.pending; i += BATCH) {
          const part = todo.slice(i, i + BATCH), out = await this.embed(part.map(([, p]) => p.text));
          part.forEach(([k], j) => this.stored.set(k, Float32Array.from(out[j])));
          if (this.db) await tx(this.db, 'readwrite', s => { part.forEach(([k], j) => s.put(this.stored.get(k)!, k)); }).catch(() => {});
          this.set({ done: Math.min(todo.length, i + BATCH) });
        }
        if (this.pending) continue;                          // notes changed meanwhile: start over with the new set
        this.vecs = new Map([...want].filter(([k]) => this.stored.has(k)).map(([k, p]) => [k, { ...p, vec: this.stored.get(k)! }]));
        const gone = [...this.stored.keys()].filter(k => !want.has(k));
        gone.forEach(k => this.stored.delete(k));
        if (this.db && gone.length) await tx(this.db, 'readwrite', s => { gone.forEach(k => s.delete(k)); }).catch(() => {});
        this.set({ state: 'ready', done: 0, todo: 0 });
      }
    } catch (e) { this.fail((e as Error).message); }
    finally { this.running = false; }
  }

  /** Notes about the question, best first; keyword = note id -> 0..1 for notes containing the words. */
  async search(query: string, keyword: Map<string, number>): Promise<Hit[]> {
    if (this.status.state === 'error' || !query.trim()) return [];
    const [q] = await this.embed([query.trim().slice(0, 500)]);
    return rank(q, this.vecs, keyword);
  }
  related(noteId: string) { return related(noteId, this.vecs); }
  get count() { return new Set([...this.vecs.values()].map(v => v.noteId)).size; }

  stop() { this.worker.terminate(); this.calls.forEach(c => c.bad(new Error('stopped'))); this.calls.clear(); this.db?.close(); }
}

/** Removes everything AI search kept on this device: vectors and the downloaded model. */
export async function forgetAi(): Promise<void> {
  await new Promise<void>(ok => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => ok(); });
  try { await caches.delete('transformers-cache'); } catch { /* no Cache Storage */ }
}
