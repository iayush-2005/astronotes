/** Tiny canvas chart drawer: lines, dots, reference lines, marks, linear or log axes. */
// Colours for drawing on the always-dark sky (orbit model, ISS map). Charts on panels use the theme's
// colours instead: plot() reads them from the CSS variables each time it draws, and swaps ACC/ICE
// for the theme's accent and blue, so charts read well in both light and dark themes.
export const INK = '#eef1f7', MUTE = '#9aa3b6', GRID = 'rgba(154,163,182,.16)', ACC = '#e0533a', ICE = '#7c9cf0';

function themeColors() {
  const css = getComputedStyle(document.documentElement), v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
  const ink = v('--ink', INK), mute = v('--mute', MUTE);
  return { ink, mute, grid: /^#[0-9a-f]{6}$/i.test(mute) ? mute + '38' : GRID, acc: v('--accent', ACC), ice: v('--ice', ICE) };
}

export interface Tick { v: number; l: string }
export interface Series { type: 'line' | 'dots'; pts: [number, number][]; color: string; w?: number; dash?: number[]; labels?: string[] }
export interface PlotOptions {
  xd: [number, number]; yd: [number, number]; xt: Tick[]; yt: Tick[];
  xlog?: boolean | number; ylog?: boolean | number; padL?: number; yl?: string;
  series: Series[];
  refs?: { y: number; l?: string }[];
  marks?: { x: number; y: number; color: string; l?: string; below?: boolean }[];
}

export function niceTicks(a: number, b: number, n = 4): { ticks: number[]; step: number } {
  let step = Math.pow(10, Math.floor(Math.log10((b - a) / n)));
  const err = (b - a) / n / step;
  step *= err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
  const out: number[] = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
  return { ticks: out, step };
}

export function plot(cv: HTMLCanvasElement, o: PlotOptions): void {
  const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
  const d = devicePixelRatio || 1; cv.width = Math.round(w * d); cv.height = Math.round(h * d);
  const c = cv.getContext('2d'); if (!c) return;
  c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, w, h);
  const T = themeColors(), INK = T.ink, MUTE = T.mute, GRID = T.grid;
  const col = (x: string) => x === ACC ? T.acc : x === ICE ? T.ice : x;
  const P = { l: o.padL || 48, r: 14, t: 12, b: 28 };
  const tx = o.xlog ? Math.log10 : (v: number) => v, ty = o.ylog ? Math.log10 : (v: number) => v;
  const [x0, x1] = o.xd.map(tx), [y0, y1] = o.yd.map(ty);
  const X = (v: number) => P.l + (tx(v) - x0) / (x1 - x0) * (w - P.l - P.r);
  const Y = (v: number) => h - P.b - (ty(v) - y0) / (y1 - y0) * (h - P.t - P.b);
  c.font = '12px "IBM Plex Sans", sans-serif'; c.lineWidth = 1;
  c.textBaseline = 'middle'; c.textAlign = 'right';
  for (const t of o.yt) { c.strokeStyle = GRID; c.beginPath(); c.moveTo(P.l, Y(t.v)); c.lineTo(w - P.r, Y(t.v)); c.stroke(); c.fillStyle = MUTE; c.fillText(t.l, P.l - 6, Y(t.v)); }
  c.textBaseline = 'alphabetic'; c.textAlign = 'center';
  for (const t of o.xt) {
    const x = X(t.v); if (x < P.l - 1 || x > w - P.r + 1) continue;
    c.fillStyle = MUTE; c.fillText(t.l, Math.min(Math.max(x, P.l + 18), w - 22), h - 8);
    c.strokeStyle = GRID; c.beginPath(); c.moveTo(x, P.t); c.lineTo(x, h - P.b); c.stroke();
  }
  c.save(); c.beginPath(); c.rect(P.l, P.t - 4, w - P.l - P.r, h - P.t - P.b + 8); c.clip();
  for (const r of o.refs || []) {
    c.setLineDash([5, 5]); c.strokeStyle = MUTE; c.beginPath(); c.moveTo(P.l, Y(r.y)); c.lineTo(w - P.r, Y(r.y)); c.stroke(); c.setLineDash([]);
    if (r.l) { c.fillStyle = MUTE; c.textAlign = 'right'; c.fillText(r.l, w - P.r - 4, Y(r.y) - 5); }
  }
  for (const s of o.series) {
    c.strokeStyle = c.fillStyle = col(s.color); c.lineWidth = s.w || 2;
    if (s.dash) c.setLineDash(s.dash);
    if (s.type === 'line') { c.beginPath(); s.pts.forEach(([x, y], k) => k ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y))); c.stroke(); }
    c.setLineDash([]);
    if (s.type === 'dots') s.pts.forEach(([x, y], k) => {
      c.fillStyle = col(s.color); c.beginPath(); c.arc(X(x), Y(y), 4.5, 0, 7); c.fill();
      if (s.labels) { c.fillStyle = INK; const right = X(x) > w - 80; c.textAlign = right ? 'right' : 'left'; c.fillText(s.labels[k], X(x) + (right ? -8 : 8), Y(y) - 7); }
    });
  }
  for (const m of o.marks || []) {
    c.fillStyle = col(m.color); c.beginPath(); c.arc(X(m.x), Y(m.y), 5, 0, 7); c.fill();
    if (m.l) { c.fillStyle = INK; const right = X(m.x) > w * 0.6; c.textAlign = right ? 'right' : 'left'; c.fillText(m.l, X(m.x) + (right ? -9 : 9), Y(m.y) + (m.below ? 16 : -9)); }
  }
  c.restore();
  if (o.yl) { c.fillStyle = MUTE; c.textAlign = 'left'; c.fillText(o.yl, P.l + 6, P.t + 10); }
}
