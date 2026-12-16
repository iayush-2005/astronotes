// The JavaScript engine must match the Rust engine to 1e-9 AU.
// qa/engine_fixture.txt is the output of: cargo run --release --manifest-path engine/Cargo.toml --example dump
// CI regenerates it from Rust and fails if Rust drifts from the committed fixture.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { jsEngine, PL, kepler } from './engine';

const lines = readFileSync(new URL('../../qa/engine_fixture.txt', import.meta.url), 'utf8').trim().split('\n');
const dates = [2378496.5, 2451545.0, 2461388.5, 2470172.5];

describe('orbit engine', () => {
  it('matches the Rust engine at four dates (all 8 planets, x y z)', () => {
    dates.forEach((jd, row) => {
      const rust = lines[row].split(',').map(Number);
      const js = Array.from(jsEngine.positions3(jd));
      expect(js.length).toBe(24);
      js.forEach((v, k) => expect(Math.abs(v - rust[k])).toBeLessThan(1e-9));
    });
  });
  it('finds the same next Mars close approach as Rust (19 Feb 2027)', () => {
    const [jd, d] = lines[4].split(',').map(Number);
    const js = Array.from(jsEngine.closest_approach(3, 2461388.5, 800));
    expect(Math.abs(js[0] - jd)).toBeLessThan(1e-6);
    expect(Math.abs(js[1] - d)).toBeLessThan(1e-9);
  });
  it("solves Kepler's equation", () => {
    for (const e of [0, 0.2056, 0.9]) for (let M = -3; M <= 3; M += 0.5) {
      const E = kepler(M, e);
      expect(Math.abs(E - e * Math.sin(E) - M)).toBeLessThan(1e-12);
    }
  });
  it("obeys Kepler's third law", () => {
    for (const p of PL) expect(Math.abs(p.T ** 2 / p.a ** 3 - 1)).toBeLessThan(0.02);
  });
});
