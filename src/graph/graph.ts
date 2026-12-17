// Graph view: every note as a dot, every [[link]] as a line, laid out by src/lib/graph.ts and drawn
// on a canvas. Drag the background to pan, scroll or pinch to zoom, drag a dot to move it, click a
// dot to open its note. The same links are also listed as text below, for keyboard and screen-reader
// users. Loaded on demand the first time the graph is shown.
import { buildGraph, simulate, bounds, type Graph, type GNode } from '../lib/graph';
import { esc } from '../lib/util';
import './graph.css';

export interface GraphSettings { local: boolean; depth: number; tags: boolean; missing: boolean; orphans: boolean }
export interface GraphHooks {
  notes(): { id: string; title: string; body: string }[];
  current(): string | null;
  openNote(id: string): void;
  openMissing(title: string): void;
  openTag(tag: string): void;
  settings: { load(): Partial<GraphSettings>; save(s: GraphSettings): void };
}
const DEFAULTS: GraphSettings = { local: false, depth: 2, tags: false, missing: true, orphans: true };
const OPTIONS: [keyof GraphSettings, string][] = [['local', 'This note only'], ['tags', 'Tags'], ['missing', 'Missing notes'], ['orphans', 'Unlinked notes']];

export class GraphView {
  private s: GraphSettings;
  private g: Graph = { nodes: [], links: [], neighbours: [], alpha: 0 };
  private canvas: HTMLCanvasElement; private ctx: CanvasRenderingContext2D;
  private tip: HTMLElement; private list: HTMLUListElement; private bar: HTMLElement;
  private k = 1; private tx = 0; private ty = 0;          // screen = world * k + (tx, ty), in CSS pixels
  private userMoved = false; private visible = false; private raf = 0; private dirty = true;
  private hover: GNode | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { node: GNode | null; x: number; y: number; moved: number; pinch?: number } | null = null;
  private colors = { bg: '#06080c', ink: '#eef1f7', mute: '#9aa3b6', line: '#262d3d', accent: '#ff6a3d', ice: '#7cc8ff', ok: '#5fd39a' };
  private ro: ResizeObserver;

  constructor(private root: HTMLElement, private hooks: GraphHooks) {
    this.s = { ...DEFAULTS, ...hooks.settings.load() };
    root.innerHTML = `
      <div class="graph-bar" role="group" aria-label="Graph options">
        ${OPTIONS.map(([k, label]) => `<button type="button" class="chip" data-opt="${k}" aria-pressed="${!!this.s[k]}">${label}</button>`).join('')}
        <span class="graph-zoom" role="group" aria-label="Zoom">
          <button type="button" class="btn sm" data-zoom="out" aria-label="Zoom out">−</button>
          <button type="button" class="btn sm" data-zoom="fit">Fit</button>
          <button type="button" class="btn sm" data-zoom="in" aria-label="Zoom in">+</button>
        </span>
      </div>
      <div class="graph-stage">
        <canvas tabindex="0" role="img"></canvas>
        <div class="graph-tip" aria-hidden="true" hidden></div>
        <p class="graph-legend" aria-hidden="true"><span class="lg-note"></span>note <span class="lg-cur"></span>open note <span class="lg-miss"></span>not written yet <span class="lg-tag"></span>tag · drag to move · scroll or pinch to zoom</p>
      </div>
      <details class="graph-list"><summary>Notes and their links, as a list</summary><ul></ul></details>`;
    this.canvas = root.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.tip = root.querySelector('.graph-tip')!;
    this.list = root.querySelector('.graph-list ul')!;
    this.bar = root.querySelector('.graph-bar')!;
    this.readColors();
    document.addEventListener('astronotes:theme', () => { this.readColors(); this.dirty = true; this.kick(); });
    this.bind();
    this.ro = new ResizeObserver(() => { this.dirty = true; this.kick(); });
    this.ro.observe(this.canvas);
    this.refresh();
  }

  /** Rebuild from the notes (after an edit, or when another note is opened), keeping dots in place. */
  refresh() {
    const cur = this.hooks.current(), first = !this.g.nodes.length;
    this.g = buildGraph(this.hooks.notes(), { tags: this.s.tags, missing: this.s.missing, orphans: this.s.orphans, focus: this.s.local ? cur : null, depth: this.s.depth }, this.g);
    if (this.hover && !this.g.nodes.includes(this.hover)) this.hover = null;
    // A new picture: do most of the settling at once (bounded to ~2 million steps of work, a few
    // milliseconds), so it appears nearly in place and only the last part animates.
    if (first) { const n = Math.max(1, this.g.nodes.length); simulate(this.g, Math.min(160, Math.floor(2e6 / (n * n)))); }
    const notes = this.g.nodes.filter(n => n.kind === 'note').length;
    this.canvas.setAttribute('aria-label', `Graph of ${notes} note${notes === 1 ? '' : 's'} and ${this.g.links.length} link${this.g.links.length === 1 ? '' : 's'}. The list below has the same links as text.`);
    this.canvas.dataset.nodes = String(this.g.nodes.length);
    this.canvas.dataset.links = String(this.g.links.length);
    this.renderList();
    this.dirty = true;
    this.kick();
  }

  setVisible(on: boolean) {
    this.visible = on;
    if (on) { this.dirty = true; this.kick(); } else { cancelAnimationFrame(this.raf); this.raf = 0; this.canvas.dataset.running = 'false'; }
  }

  setOption(key: 'local' | 'tags' | 'missing' | 'orphans', on: boolean) {
    this.s[key] = on;
    this.bar.querySelector(`[data-opt=${key}]`)?.setAttribute('aria-pressed', String(on));
    this.hooks.settings.save(this.s);
    this.userMoved = false;
    this.refresh();
  }

  destroy() { this.setVisible(false); this.ro.disconnect(); this.root.innerHTML = ''; }

  /* ---------- drawing ---------- */
  private kick() {
    if (!this.visible || this.raf) return;
    this.canvas.dataset.running = 'true';
    const frame = () => {
      this.raf = 0;
      if (!this.visible) return;
      const moving = simulate(this.g, 1);
      if (moving && !this.userMoved) this.fit(false);
      if (moving || this.dirty) this.draw();
      this.dirty = false;
      if (moving || this.drag) this.raf = requestAnimationFrame(frame);
      else { this.canvas.dataset.running = 'false'; this.publishLayout(); }
    };
    this.raf = requestAnimationFrame(frame);
  }
  private size() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, d = devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(w * d) || this.canvas.height !== Math.round(h * d)) { this.canvas.width = Math.round(w * d); this.canvas.height = Math.round(h * d); }
    return { w, h, d };
  }
  private radius(n: GNode) { return (n.kind === 'note' ? 5 : 4) + Math.sqrt(n.degree) * 2.2; }
  private fit(animate = true) {
    const { w, h } = this.size(); if (!w || !h) return;
    const b = bounds(this.g.nodes), bw = b.x1 - b.x0 + 120, bh = b.y1 - b.y0 + 100;
    const k = Math.min(w / bw, h / bh, 2.2);
    this.k = Math.max(0.15, k);
    this.tx = w / 2 - (b.x0 + b.x1) / 2 * this.k;
    this.ty = h / 2 - (b.y0 + b.y1) / 2 * this.k;
    this.canvas.dataset.zoom = this.k.toFixed(3);
    if (animate) { this.dirty = true; this.kick(); }
  }
  private draw() {
    const { w, h, d } = this.size(); if (!w || !h) return;
    const { ctx, g, colors: c } = this, cur = this.hooks.current();
    const focus = this.hover ? g.nodes.indexOf(this.hover) : -1;
    const lit = focus >= 0 ? new Set([focus, ...g.neighbours[focus]]) : null;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = c.bg; ctx.fillRect(0, 0, w, h);
    ctx.setTransform(d * this.k, 0, 0, d * this.k, d * this.tx, d * this.ty);
    ctx.lineWidth = 1.2 / this.k;
    for (const l of g.links) {
      const on = lit && (l.s === focus || l.t === focus);
      ctx.strokeStyle = on ? c.accent : c.line; ctx.globalAlpha = lit && !on ? 0.25 : 0.9;
      ctx.beginPath(); ctx.moveTo(g.nodes[l.s].x, g.nodes[l.s].y); ctx.lineTo(g.nodes[l.t].x, g.nodes[l.t].y); ctx.stroke();
    }
    g.nodes.forEach((n, i) => {
      const r = this.radius(n), isCur = n.noteId === cur;
      ctx.globalAlpha = lit && !lit.has(i) ? 0.25 : 1;
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      if (n.kind === 'missing') { ctx.fillStyle = c.bg; ctx.fill(); ctx.strokeStyle = c.mute; ctx.lineWidth = 1.5 / this.k; ctx.stroke(); }
      else { ctx.fillStyle = isCur ? c.accent : n.kind === 'tag' ? c.ok : c.ice; ctx.fill(); }
      if (isCur) { ctx.beginPath(); ctx.arc(n.x, n.y, r + 4 / this.k, 0, Math.PI * 2); ctx.strokeStyle = c.accent; ctx.lineWidth = 1.5 / this.k; ctx.stroke(); }
    });
    // Labels in screen space so text stays crisp: all of them when zoomed in, else the lit ones.
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.font = '500 12px "IBM Plex Sans", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    g.nodes.forEach((n, i) => {
      const show = this.k >= 0.85 || (lit && lit.has(i)) || n.noteId === cur || g.nodes.length <= 12;
      if (!show) return;
      const sx = n.x * this.k + this.tx, sy = (n.y + this.radius(n)) * this.k + this.ty + 4;
      if (sx < -100 || sx > w + 100 || sy < -20 || sy > h + 20) return;
      const text = n.label.length > 32 ? n.label.slice(0, 31) + '…' : n.label;
      ctx.globalAlpha = lit && !lit.has(i) ? 0.3 : 1;
      ctx.lineWidth = 3; ctx.strokeStyle = c.bg; ctx.strokeText(text, sx, sy);
      ctx.fillStyle = n === this.hover ? c.ink : n.kind === 'missing' ? c.mute : c.ink; ctx.fillText(text, sx, sy);
    });
    ctx.globalAlpha = 1;
    this.canvas.dataset.zoom = this.k.toFixed(3);
  }
  /** Where each dot is on screen, for tests and debugging (small graphs only). */
  private publishLayout() {
    if (this.g.nodes.length > 300) { delete this.canvas.dataset.layout; return; }
    this.canvas.dataset.layout = JSON.stringify(this.g.nodes.map(n => ({ label: n.label, kind: n.kind, x: Math.round(n.x * this.k + this.tx), y: Math.round(n.y * this.k + this.ty) })));
  }

  /* ---------- interaction ---------- */
  private toWorld(sx: number, sy: number) { return { x: (sx - this.tx) / this.k, y: (sy - this.ty) / this.k }; }
  private at(sx: number, sy: number): GNode | null {
    const p = this.toWorld(sx, sy);
    let best: GNode | null = null, bd = Infinity;
    for (const n of this.g.nodes) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < this.radius(n) + 8 / this.k && d < bd) { bd = d; best = n; } }
    return best;
  }
  private zoomAt(sx: number, sy: number, factor: number) {
    const k = Math.min(6, Math.max(0.15, this.k * factor)), p = this.toWorld(sx, sy);
    this.k = k; this.tx = sx - p.x * k; this.ty = sy - p.y * k;
    this.userMoved = true; this.dirty = true; this.draw(); this.publishLayout();
  }
  private open(n: GNode) {
    if (n.kind === 'note' && n.noteId) this.hooks.openNote(n.noteId);
    else if (n.kind === 'missing') this.hooks.openMissing(n.label);
    else this.hooks.openTag(n.label.slice(1));
  }
  /** The graph follows the colour theme: background, labels and dots come from the CSS variables. */
  private readColors(): void {
    const css = getComputedStyle(document.documentElement), v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
    this.colors = { bg: v('--graph-bg', this.colors.bg), ink: v('--ink', this.colors.ink), mute: v('--mute', this.colors.mute), line: v('--line', this.colors.line), accent: v('--accent', this.colors.accent), ice: v('--ice', this.colors.ice), ok: v('--ok', this.colors.ok) };
  }

  private bind() {
    const cv = this.canvas, local = (e: PointerEvent | WheelEvent | MouseEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId);
      const p = local(e); this.pointers.set(e.pointerId, p);
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        if (this.drag?.node) this.drag.node.pinned = false;
        this.drag = { node: null, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, moved: 99, pinch: Math.hypot(a.x - b.x, a.y - b.y) };
        return;
      }
      const node = this.at(p.x, p.y);
      this.drag = { node, x: p.x, y: p.y, moved: 0 };
      if (node) { node.pinned = true; this.g.alpha = Math.max(this.g.alpha, 0.25); this.kick(); }
    });
    cv.addEventListener('pointermove', e => {
      const p = local(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
      const d = this.drag;
      if (!d) {                                            // hovering
        const n = this.at(p.x, p.y);
        if (n !== this.hover) { this.hover = n; cv.style.cursor = n ? 'pointer' : 'grab'; this.showTip(n, p); this.dirty = true; this.draw(); }
        return;
      }
      if (d.pinch !== undefined && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()], dist = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        this.tx += mid.x - d.x; this.ty += mid.y - d.y; d.x = mid.x; d.y = mid.y;
        this.zoomAt(mid.x, mid.y, dist / d.pinch); d.pinch = dist;
        return;
      }
      d.moved += Math.hypot(p.x - d.x, p.y - d.y);
      if (d.node) { const w = this.toWorld(p.x, p.y); d.node.x = w.x; d.node.y = w.y; d.node.vx = d.node.vy = 0; this.userMoved = true; this.g.alpha = Math.max(this.g.alpha, 0.1); this.kick(); }
      else { this.tx += p.x - d.x; this.ty += p.y - d.y; this.userMoved = true; cv.style.cursor = 'grabbing'; this.dirty = true; this.draw(); }
      d.x = p.x; d.y = p.y;
    });
    const end = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      const d = this.drag;
      if (!d || this.pointers.size) return;
      this.drag = null; cv.style.cursor = this.hover ? 'pointer' : 'grab';
      if (d.node) { d.node.pinned = false; if (d.moved < 5 && e.type === 'pointerup') this.open(d.node); }
      this.publishLayout();
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => { if (!this.drag && this.hover) { this.hover = null; this.showTip(null); this.dirty = true; this.draw(); } });
    cv.addEventListener('wheel', e => { e.preventDefault(); const p = local(e); this.zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015))); }, { passive: false });
    cv.addEventListener('dblclick', e => { const p = local(e); if (!this.at(p.x, p.y)) { this.userMoved = false; this.fit(); this.draw(); this.publishLayout(); } });
    cv.addEventListener('keydown', e => {
      const { w, h } = this.size(), step = 60;
      const act: Record<string, () => void> = {
        '+': () => this.zoomAt(w / 2, h / 2, 1.25), '=': () => this.zoomAt(w / 2, h / 2, 1.25), '-': () => this.zoomAt(w / 2, h / 2, 0.8),
        '0': () => { this.userMoved = false; this.fit(); this.draw(); this.publishLayout(); },
        ArrowLeft: () => { this.tx += step; }, ArrowRight: () => { this.tx -= step; }, ArrowUp: () => { this.ty += step; }, ArrowDown: () => { this.ty -= step; },
      };
      if (!act[e.key]) return;
      e.preventDefault(); act[e.key](); this.userMoved = true; this.draw(); this.publishLayout();
    });
    this.bar.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button'); if (!b) return;
      if (b.dataset.opt) { const k = b.dataset.opt as 'local'; this.setOption(k, !this.s[k]); }
      else if (b.dataset.zoom === 'fit') { this.userMoved = false; this.fit(); this.draw(); this.publishLayout(); }
      else if (b.dataset.zoom) { const { w, h } = this.size(); this.zoomAt(w / 2, h / 2, b.dataset.zoom === 'in' ? 1.25 : 0.8); }
    });
    this.list.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-key]'); if (!b) return;
      const n = this.g.nodes.find(x => x.key === b.dataset.key); if (n) this.open(n);
    });
  }
  private showTip(n: GNode | null, p?: { x: number; y: number }) {
    if (!n || !p) { this.tip.hidden = true; return; }
    this.tip.textContent = n.kind === 'note' ? `${n.label} · ${n.degree} link${n.degree === 1 ? '' : 's'}` : n.kind === 'missing' ? `${n.label} · not written yet, click to create` : `${n.label} · click to search`;
    this.tip.style.left = `${p.x + 14}px`; this.tip.style.top = `${p.y + 14}px`; this.tip.hidden = false;
  }
  private renderList() {
    const g = this.g, cur = this.hooks.current();
    const kindNote = (n: GNode) => n.kind === 'missing' ? ' (not written yet)' : '';
    const items = g.nodes.map((n, i) => ({ n, i })).filter(x => x.n.kind === 'note').sort((a, b) => a.n.label.localeCompare(b.n.label));
    this.list.innerHTML = items.length ? items.map(({ n, i }) => {
      const nb = [...g.neighbours[i]].map(j => g.nodes[j]).sort((a, b) => a.label.localeCompare(b.label));
      return `<li${n.noteId === cur ? ' class="cur"' : ''}><button type="button" class="linkish" data-key="${esc(n.key)}">${esc(n.label)}</button> <span>${nb.length ? '— ' + nb.map(m => `<button type="button" class="linkish ${m.kind}" data-key="${esc(m.key)}">${esc(m.label)}${kindNote(m)}</button>`).join(', ') : '— no links'}</span></li>`;
    }).join('') : '<li>No notes to show.</li>';
  }
}
