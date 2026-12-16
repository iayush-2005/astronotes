/**
 * Orbit engine, JavaScript twin of the Rust crate in engine/src/lib.rs.
 * JPL approximate elements (table 1, valid 1800-2050):
 * [a (AU), e, I, L, longitude of perihelion, longitude of node] and their rates per Julian century.
 * Both engines must return identical numbers; the parity test checks this.
 */
type Six = [number, number, number, number, number, number];
export const EL: ReadonlyArray<readonly [Six, Six]> = [
  [[0.38709927, 0.20563593, 7.00497902, 252.25032350, 77.45779628, 48.33076593], [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081]],
  [[0.72333566, 0.00677672, 3.39467605, 181.97909950, 131.60246718, 76.67984255], [0.00000390, -0.00004107, -0.00078890, 58517.81538729, 0.00268329, -0.27769418]],
  [[1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0], [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0]],
  [[1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891], [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]],
  [[5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909], [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106]],
  [[9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448], [-0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]],
  [[19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.95427630, 74.01692503], [-0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589]],
  [[30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574], [0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664]]
];

export interface Planet { i: number; n: string; c: string; r: number; a: number; e: number; T: number }
export const PL: Planet[] = ([
  ['Mercury', '#b8b1a6', 3], ['Venus', '#ecd3a0', 4.5], ['Earth', '#5fb3ff', 4.5], ['Mars', '#ff6a3d', 3.8],
  ['Jupiter', '#dcae84', 7], ['Saturn', '#e8d394', 6], ['Uranus', '#a6e6e2', 5], ['Neptune', '#7d97ff', 5]
] as const).map(([n, c, r], i) => ({ i, n, c, r, a: EL[i][0][0], e: EL[i][0][1], T: 36000 / EL[i][1][3] }));

export const EARTH = 2;
export const J2000 = 2451545;
export const VALID: readonly [number, number] = [2378496.5, 2470172.5]; // 1800-01-01 .. 2050-01-01
const rad = (d: number) => d * Math.PI / 180;

export function kepler(M: number, e: number): number {
  let E = M + e * Math.sin(M);
  for (let k = 0; k < 8; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return E;
}
function elements(i: number, jd: number): Six {
  const t = (jd - J2000) / 36525;
  return EL[i][0].map((v, k) => { const x = v + EL[i][1][k] * t; return k >= 2 ? rad(x) : x; }) as Six;
}
function orbitPoint(el: Six, E: number): [number, number, number] {
  const [a, e, inc, , peri, node] = el, w = peri - node;
  const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cw = Math.cos(w), sw = Math.sin(w), cn = Math.cos(node), sn = Math.sin(node), ci = Math.cos(inc), si = Math.sin(inc);
  return [(cw * cn - sw * sn * ci) * xp + (-sw * cn - cw * sn * ci) * yp, (cw * sn + sw * cn * ci) * xp + (-sw * sn + cw * cn * ci) * yp, sw * si * xp + cw * si * yp];
}
export function helio3(i: number, jd: number): [number, number, number] {
  const el = elements(i, jd), d = (el[3] - el[4]) * 180 / Math.PI;
  const M = rad((((d + 180) % 360) + 360) % 360 - 180);
  return orbitPoint(el, kepler(M, el[1]));
}
export function dist(i: number, jd: number): number {
  const p = helio3(i, jd), o = i === EARTH ? [0, 0, 0] : helio3(EARTH, jd);
  return Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
}

/** The interface both engines implement (Rust exports the same names through wasm-bindgen). */
export interface Engine {
  kind: 'js' | 'rust';
  positions(jd: number): ArrayLike<number>;
  positions3(jd: number): ArrayLike<number>;
  orbit_path(i: number, n: number): ArrayLike<number>;
  distance_series(i: number, jd0: number, days: number, step: number): ArrayLike<number>;
  closest_approach(i: number, jd0: number, days: number): ArrayLike<number>;
}

export const jsEngine: Engine = {
  kind: 'js',
  positions: jd => PL.flatMap(p => helio3(p.i, jd).slice(0, 2)),
  positions3: jd => PL.flatMap(p => helio3(p.i, jd)),
  orbit_path: (i, n) => {
    const el = elements(i, J2000 + 9490), out: number[] = [];
    for (let k = 0; k <= n; k++) out.push(...orbitPoint(el, 2 * Math.PI * k / n).slice(0, 2));
    return out;
  },
  distance_series: (i, jd0, days, step) => {
    const out: number[] = [];
    for (let k = 0; k <= Math.floor(days / step); k++) { const jd = jd0 + k * step; out.push(jd, dist(i, jd)); }
    return out;
  },
  closest_approach: (i, jd0, days) => {
    let best: [number, number] = [jd0, Infinity];
    for (let jd = jd0; jd <= jd0 + days; jd += 1) { const d = dist(i, jd); if (d < best[1]) best = [jd, d]; }
    for (let jd = best[0] - 1; jd <= best[0] + 1; jd += 1 / 24) { const d = dist(i, jd); if (d < best[1]) best = [jd, d]; }
    return best;
  }
};

/** Load the Rust → WebAssembly build from ./pkg/ if it was built; resolves to null if not. */
export async function loadRustEngine(): Promise<Engine | null> {
  try {
    const url = new URL('pkg/astronotes_engine.js', document.baseURI).href;
    const m = await import(/* @vite-ignore */ url);
    await m.default();
    return { kind: 'rust', positions: m.positions, positions3: m.positions3, orbit_path: m.orbit_path, distance_series: m.distance_series, closest_approach: m.closest_approach };
  } catch {
    return null;
  }
}

export const jdNow = (): number => Date.now() / 864e5 + 2440587.5;
export const jdDate = (jd: number): Date => new Date((jd - 2440587.5) * 864e5);
export const fmtDate = (jd: number): string => jdDate(jd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
