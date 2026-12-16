/** Small shared helpers. */
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export const unesc = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** localStorage wrapper that never throws (storage can be disabled or full). */
export const store = {
  get<T>(k: string, d: T): T {
    try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; }
  },
  set(k: string, v: unknown): boolean {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; }
  },
  del(k: string): void {
    try { localStorage.removeItem(k); } catch { /* storage unavailable */ }
  }
};

export const uid = (): string => Math.random().toString(36).slice(2, 10);

export function ago(t: number, now = Date.now()): string {
  const s = (now - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Load a classic script, optionally pinned with a Subresource Integrity hash. */
export function loadScript(src: string, integrity?: string): Promise<Event> {
  return new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = src;
    if (integrity) { s.integrity = integrity; s.crossOrigin = 'anonymous'; }
    s.onload = ok; s.onerror = bad;
    document.body.appendChild(s);
  });
}
