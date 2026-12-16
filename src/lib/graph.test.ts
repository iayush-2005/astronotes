import { describe, expect, test } from 'vitest';
import { buildGraph, simulate, linkTargets, bounds, type Graph } from './graph';

const NOTES = [
  { id: 'a', title: 'Start here', body: 'See [[Planets]], [[Kepler\'s laws|the laws]] and [[Moon phases]]. #howto' },
  { id: 'b', title: "Kepler's laws", body: 'Links to [[planets]] and [[Planets]] again, and itself: [[Kepler\'s laws]]. #orbits #physics' },
  { id: 'c', title: 'Planets', body: 'No links here. #orbits' },
  { id: 'd', title: 'Lonely', body: 'Nobody links here and `[[Planets]]` is code.' },
];
const labels = (g: Graph) => g.nodes.map(n => n.label).sort();
const linkSet = (g: Graph) => g.links.map(l => [g.nodes[l.s].label, g.nodes[l.t].label].sort().join(' — ')).sort();
const dist = (g: Graph, a: string, b: string) => { const p = g.nodes.find(n => n.label === a)!, q = g.nodes.find(n => n.label === b)!; return Math.hypot(p.x - q.x, p.y - q.y); };

describe('links in a note', () => {
  test('targets as written, aliases dropped, each once, none from code', () => {
    expect(linkTargets("[[A]] [[a]] [[B|shown]] `[[C]]` ```\n[[D]]\n``` [[ E ]]")).toEqual(['A', 'B', 'E']);
  });
});

describe('building the graph', () => {
  test('notes link case-insensitively; duplicates and self-links are dropped', () => {
    const g = buildGraph(NOTES, { missing: false });
    expect(linkSet(g)).toEqual(["Kepler's laws — Planets", "Kepler's laws — Start here", 'Planets — Start here']);
  });
  test('links to notes that do not exist yet can be shown as their own nodes', () => {
    expect(labels(buildGraph(NOTES, { missing: true }))).toContain('Moon phases');
    expect(labels(buildGraph(NOTES, { missing: false }))).not.toContain('Moon phases');
    expect(buildGraph(NOTES).nodes.find(n => n.label === 'Moon phases')!.kind).toBe('missing');
  });
  test('tags can be shown as nodes linked to every note that uses them', () => {
    const g = buildGraph(NOTES, { tags: true, missing: false });
    expect(labels(g)).toEqual(expect.arrayContaining(['#orbits', '#physics', '#howto']));
    expect(g.nodes.find(n => n.label === '#orbits')!.degree).toBe(2);
  });
  test('notes without any links can be hidden', () => {
    expect(labels(buildGraph(NOTES, { orphans: true }))).toContain('Lonely');
    expect(labels(buildGraph(NOTES, { orphans: false }))).not.toContain('Lonely');
  });
  test('local graph: only notes within N links of the current note', () => {
    expect(labels(buildGraph(NOTES, { focus: 'c', depth: 1, missing: true }))).toEqual(["Kepler's laws", 'Planets', 'Start here']);
    expect(labels(buildGraph(NOTES, { focus: 'd', depth: 2 }))).toEqual(['Lonely']);
    expect(labels(buildGraph(NOTES, { focus: 'c', depth: 2, missing: true }))).toContain('Moon phases');
  });
  test('degree counts links, which sets the size of each dot', () => {
    const g = buildGraph(NOTES, { missing: false });
    expect(g.nodes.find(n => n.label === "Kepler's laws")!.degree).toBe(2);
    expect(g.nodes.find(n => n.label === 'Lonely')!.degree).toBe(0);
  });
});

describe('layout', () => {
  test('settles: stops moving, with no NaN, within a few hundred steps', () => {
    const g = buildGraph(NOTES, { tags: true });
    let steps = 0;
    while (simulate(g) && steps < 2000) steps++;
    expect(steps).toBeLessThan(600);
    expect(g.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });
  test('linked notes end up closer together than unlinked ones', () => {
    const g = buildGraph(NOTES, { missing: false });
    simulate(g, 600);
    expect(dist(g, 'Planets', "Kepler's laws")).toBeLessThan(dist(g, 'Planets', 'Lonely'));
  });
  test('the same notes always give the same picture', () => {
    const a = buildGraph(NOTES), b = buildGraph(NOTES);
    simulate(a, 200); simulate(b, 200);
    expect(a.nodes.map(n => [n.x, n.y])).toEqual(b.nodes.map(n => [n.x, n.y]));
  });
  test('rebuilding after an edit keeps existing dots where they were', () => {
    const g = buildGraph(NOTES); simulate(g, 600);
    const before = g.nodes.find(n => n.label === 'Planets')!;
    const edited = NOTES.map(n => n.id === 'd' ? { ...n, body: 'Now links [[Planets]]' } : n);
    const g2 = buildGraph(edited, {}, g);
    const after = g2.nodes.find(n => n.label === 'Planets')!;
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    expect(g2.alpha).toBeGreaterThan(0.1);                 // a structural change wakes the layout
  });
  test('a dot held by the pointer stays put', () => {
    const g = buildGraph(NOTES);
    g.nodes[0].pinned = true; g.nodes[0].x = 123; g.nodes[0].y = -45;
    simulate(g, 50);
    expect([g.nodes[0].x, g.nodes[0].y]).toEqual([123, -45]);
  });
  test('big notebooks stay fast: 300 notes, 600 links, 100 steps in well under a second', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: 'n' + i, title: 'Note ' + i, body: `[[Note ${(i * 7) % 300}]] [[Note ${(i * 13 + 1) % 300}]]` }));
    const g = buildGraph(many);
    const t0 = performance.now(); simulate(g, 100);
    expect(performance.now() - t0).toBeLessThan(1000);
    const b = bounds(g.nodes);
    expect(Number.isFinite(b.x1 - b.x0)).toBe(true);
  });
});
