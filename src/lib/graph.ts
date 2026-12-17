// Graph view data: which notes link to which, laid out by a small force simulation (linked notes
// pull together, all notes push apart, a gentle pull to the centre). Pure functions, no DOM, so they
// are unit-tested (graph.test.ts) and the same layout comes out every time for the same notes.
import { stripCode, tagsOf } from './markdown';

export type NodeKind = 'note' | 'missing' | 'tag';
export interface GNode {
  key: string;            // 'n:<note id>', 'm:<missing title>', 't:<tag>'
  kind: NodeKind;
  label: string;
  noteId?: string;
  x: number; y: number; vx: number; vy: number;
  degree: number;
  pinned?: boolean;       // held by the pointer while dragging
}
export interface GLink { s: number; t: number }
export interface Graph { nodes: GNode[]; links: GLink[]; neighbours: Set<number>[]; alpha: number }
export interface GraphOptions {
  tags?: boolean;         // tags as nodes
  missing?: boolean;      // [[links]] to notes that don't exist yet
  orphans?: boolean;      // notes with no links at all
  focus?: string | null;  // local graph: only notes within `depth` links of this note id
  depth?: number;
}
export interface GraphNoteInput { id: string; title: string; body: string }

/** [[Targets]] in a note, as written (aliases dropped, code ignored), each once regardless of case. */
export function linkTargets(body: string): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const m of stripCode(body).matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)) {
    const t = m[1].trim(), k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out;
}

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function buildGraph(notes: readonly GraphNoteInput[], opts: GraphOptions = {}, prev?: Graph): Graph {
  const { tags = false, missing = true, orphans = true, focus = null, depth = 1 } = opts;
  const byTitle = new Map(notes.map(n => [n.title.trim().toLowerCase(), n]));
  const keys: string[] = [], meta = new Map<string, { kind: NodeKind; label: string; noteId?: string }>();
  const add = (key: string, kind: NodeKind, label: string, noteId?: string) => { if (!meta.has(key)) { meta.set(key, { kind, label, noteId }); keys.push(key); } };
  const pairs = new Set<string>(), raw: [string, string][] = [];
  const link = (a: string, b: string) => { if (a === b) return; const p = a < b ? `${a}\n${b}` : `${b}\n${a}`; if (!pairs.has(p)) { pairs.add(p); raw.push([a, b]); } };

  for (const n of notes) add('n:' + n.id, 'note', n.title, n.id);
  for (const n of notes) {
    const from = 'n:' + n.id;
    for (const target of linkTargets(n.body)) {
      const hit = byTitle.get(target.toLowerCase());
      if (hit) link(from, 'n:' + hit.id);
      else if (missing) { const k = 'm:' + target.toLowerCase(); add(k, 'missing', target); link(from, k); }
    }
    if (tags) for (const t of tagsOf(n.body)) { const k = 't:' + t; add(k, 'tag', '#' + t); link(from, k); }
  }

  // Which nodes to keep: drop unlinked notes if asked, then cut down to the local graph if asked.
  const adj = new Map<string, Set<string>>(keys.map(k => [k, new Set()]));
  for (const [a, b] of raw) { adj.get(a)!.add(b); adj.get(b)!.add(a); }
  const focusKey = focus ? 'n:' + focus : null;
  let keep = new Set(keys.filter(k => orphans || adj.get(k)!.size > 0 || k === focusKey));
  if (focusKey && meta.has(focusKey)) {
    const seen = new Set([focusKey]);
    let frontier = [focusKey];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const k of frontier) for (const nb of adj.get(k)!) if (keep.has(nb) && !seen.has(nb)) { seen.add(nb); next.push(nb); }
      frontier = next;
    }
    keep = seen;
  }

  const kept = keys.filter(k => keep.has(k));
  const index = new Map(kept.map((k, i) => [k, i]));
  const links: GLink[] = raw.filter(([a, b]) => index.has(a) && index.has(b)).map(([a, b]) => ({ s: index.get(a)!, t: index.get(b)! }));
  const neighbours = kept.map(() => new Set<number>());
  for (const l of links) { neighbours[l.s].add(l.t); neighbours[l.t].add(l.s); }

  // Positions: keep where a node already was; put a new one near a placed neighbour, or on a spiral.
  const old = new Map(prev?.nodes.map(n => [n.key, n]) ?? []);
  const nodes: GNode[] = kept.map((key, i) => {
    const m = meta.get(key)!, o = old.get(key);
    const base = { key, kind: m.kind, label: m.label, noteId: m.noteId, degree: neighbours[i].size };
    if (o) return { ...base, x: o.x, y: o.y, vx: o.vx, vy: o.vy, pinned: o.pinned };
    const r = 40 * Math.sqrt(i + 0.5), a = i * GOLDEN;
    return { ...base, x: r * Math.cos(a), y: r * Math.sin(a), vx: 0, vy: 0 };
  });
  nodes.forEach((n, i) => {
    if (old.has(n.key)) return;
    const placed = [...neighbours[i]].map(j => nodes[j]).find(m => old.has(m.key));
    if (placed) { const h = hash(n.key), a = (h % 628) / 100; n.x = placed.x + 30 * Math.cos(a); n.y = placed.y + 30 * Math.sin(a); }
  });

  const changed = !prev || prev.nodes.length !== nodes.length || prev.links.length !== links.length || nodes.some(n => !old.has(n.key));
  return { nodes, links, neighbours, alpha: changed ? Math.max(prev?.alpha ?? 0, prev ? 0.5 : 1) : prev!.alpha };
}

export const SIM = { repel: 1800, spring: 0.05, length: 70, gravity: 0.015, damping: 0.6, maxSpeed: 40, decay: 0.978, minAlpha: 0.004 };

/** Advance the layout `ticks` steps. Returns true while it is still moving noticeably. */
export function simulate(g: Graph, ticks = 1): boolean {
  const { nodes, links } = g, n = nodes.length;
  for (let t = 0; t < ticks; t++) {
    if (g.alpha < SIM.minAlpha) return false;
    const a = g.alpha;
    for (let i = 0; i < n; i++) {
      const p = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const q = nodes[j];
        let dx = p.x - q.x, dy = p.y - q.y, d2 = dx * dx + dy * dy;
        if (d2 < 0.01) { dx = (i - j) * 0.1 || 0.1; dy = 0.1; d2 = dx * dx + dy * dy; }
        const d = Math.sqrt(d2), f = SIM.repel * a / Math.max(d2, 36);
        const fx = dx / d * f, fy = dy / d * f;
        p.vx += fx; p.vy += fy; q.vx -= fx; q.vy -= fy;
      }
    }
    for (const l of links) {
      const p = nodes[l.s], q = nodes[l.t];
      const dx = q.x - p.x, dy = q.y - p.y, d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = SIM.spring * (d - SIM.length) * a, fx = dx / d * f, fy = dy / d * f;
      p.vx += fx; p.vy += fy; q.vx -= fx; q.vy -= fy;
    }
    for (const p of nodes) {
      p.vx -= p.x * SIM.gravity * a; p.vy -= p.y * SIM.gravity * a;
      p.vx *= SIM.damping; p.vy *= SIM.damping;
      const s = Math.hypot(p.vx, p.vy);
      if (s > SIM.maxSpeed) { p.vx *= SIM.maxSpeed / s; p.vy *= SIM.maxSpeed / s; }
      if (p.pinned) { p.vx = 0; p.vy = 0; continue; }
      p.x += p.vx; p.y += p.vy;
    }
    g.alpha *= SIM.decay;
  }
  return g.alpha >= SIM.minAlpha;
}

/** Box around all nodes, for fitting the view. */
export function bounds(nodes: readonly GNode[]): { x0: number; y0: number; x1: number; y1: number } {
  if (!nodes.length) return { x0: -100, y0: -100, x1: 100, y1: 100 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
  return { x0, y0, x1, y1 };
}
