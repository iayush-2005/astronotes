// AI search with the REAL model, all-MiniLM-L6-v2 (run: make ai-check). The browser tests use a small
// stand-in model; this checks that the real one, through the app's own passages() and rank(), finds
// notes by meaning. It prints every score so the thresholds in src/lib/semantic.ts can be tuned.
import { test, expect } from 'vitest';
import { env, pipeline } from '@huggingface/transformers';
import { passages, rank, related, MEANING_FLOOR } from '../src/lib/semantic';

env.cacheDir = '.ai-cache';
const NOTES = [
  ['Mars', 'Mars is the red planet with a thin carbon dioxide atmosphere, two small moons Phobos and Deimos, and the giant volcano Olympus Mons.'],
  ['Venus', 'Venus has a thick carbon dioxide atmosphere and the hottest planet surface; it rotates backwards. Brightest planet in the evening sky.'],
  ['Jupiter', 'Jupiter is the largest planet, a gas giant with the Great Red Spot storm and four Galilean moons seen in small telescopes.'],
  ['ISS', 'The International Space Station orbits Earth every 93 minutes; crew arrive on Soyuz and Crew Dragon spacecraft.'],
  ['Chandrayaan-3', 'ISRO landed Chandrayaan-3 near the lunar south pole; the Vikram lander and Pragyan rover worked for one lunar day.'],
  ['Artemis II', 'Artemis II sends a crew of four around the Moon on the Orion spacecraft launched by the SLS rocket.'],
  ['Dobsonian', 'A Dobsonian telescope is a Newtonian reflector on a simple alt-azimuth mount; big aperture for the money. Collimate the mirror.'],
  ['Eyepieces', 'Eyepiece focal length sets magnification: telescope focal length divided by eyepiece focal length. Wide field eyepieces help.'],
  ["Kepler's laws", 'Planets move in ellipses with the Sun at one focus, sweep equal areas in equal times, and the square of the period grows with the cube of the distance.'],
  ['Groceries', 'Buy rice, lentils, coffee and bread on the way home.'],
].map(([title, body], i) => ({ id: title, title, body, updated: i }));

test('the real model finds notes by meaning', async () => {
  const ex = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' });
  const embed = async (t: string[]) => { const o = await ex(t, { pooling: 'mean', normalize: true }); const d = o.dims[1]; return t.map((_, i) => (o.data as Float32Array).slice(i * d, (i + 1) * d)); };
  const ps = NOTES.flatMap(passages), vs = await embed(ps.map(p => p.text));
  const vecs = new Map(ps.map((p, i) => [p.key, { noteId: p.noteId, text: p.text, vec: vs[i] }]));
  const cases: [string, string][] = [
    ['the red one with two moons', 'Mars'], ['astronauts living in orbit', 'ISS'], ['Indian moon landing', 'Chandrayaan-3'],
    ['how magnification works', 'Eyepieces'], ['why orbits are oval', "Kepler's laws"], ['hottest world in the solar system', 'Venus'],
    ['what to pick up from the shop', 'Groceries'],
  ];
  let ok = 0;
  for (const [q, want] of cases) {
    const [v] = await embed([q]), hits = rank(v, vecs, new Map());
    const top = hits.slice(0, 3).map(h => `${h.id} ${h.meaning.toFixed(2)}`).join(', ');
    const pass = hits[0]?.id === want; ok += +pass;
    console.log(`${pass ? 'ok  ' : 'MISS'} "${q}" -> ${top}   (want ${want})`);
  }
  const [off] = await embed(['tax return filing deadline']);
  const stray = rank(off, vecs, new Map());
  console.log(`unrelated question: ${stray.length ? stray.map(h => `${h.id} ${h.meaning.toFixed(2)}`).join(', ') : 'nothing above the floor'} (floor ${MEANING_FLOOR})`);
  const rel = related('Mars', vecs).map(r => `${r.id} ${r.score.toFixed(2)}`);
  console.log(`related to Mars: ${rel.join(', ') || 'none'}`);
  expect(ok).toBeGreaterThanOrEqual(cases.length - 1);     // all, or all but one
  expect(stray.length).toBeLessThanOrEqual(1);
  expect(rel.join(' ')).toMatch(/Venus|Jupiter/);
});
