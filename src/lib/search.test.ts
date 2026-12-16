import { describe, expect, test } from 'vitest';
import { fuzzy, rank, parseQuery, searchNotes, snippets, markup, type SearchNote } from './search';
import { esc } from './util';

const TITLES = ['Start here', "Kepler's laws", 'Orbital elements', 'Planets', 'ISS', 'Observing log template'];

describe('fuzzy matching (quick switcher, commands)', () => {
  test('letters must appear in order; case and accents do not matter', () => {
    expect(fuzzy('kpl', "Kepler's laws")).not.toBeNull();
    expect(fuzzy('lpk', "Kepler's laws")).toBeNull();
    expect(fuzzy('KEP', "kepler")).not.toBeNull();
    expect(fuzzy('ecole', 'École')).not.toBeNull();
  });
  test('abbreviations and word starts rank the intended note first', () => {
    expect(rank(TITLES, 'kplaw', t => t)[0].item).toBe("Kepler's laws");
    expect(rank(TITLES, 'oe', t => t)[0].item).toBe('Orbital elements');
    expect(rank(TITLES, 'plan', t => t)[0].item).toBe('Planets');
    expect(rank(TITLES, 'iss', t => t)[0].item).toBe('ISS');
  });
  test('an exact title beats a longer one containing it', () => {
    expect(rank(['Mars missions', 'Mars'], 'mars', t => t)[0].item).toBe('Mars');
  });
  test('ranges mark the matched letters, joined into runs', () => {
    expect(fuzzy('plan', 'Planets')!.ranges).toEqual([[0, 4]]);
    expect(fuzzy('kl', "Kepler's laws")!.ranges).toEqual([[0, 1], [9, 10]]);   // the l of "laws", not of "Kepler"
  });
  test('an empty query keeps the given order (recent notes first)', () => {
    expect(rank(TITLES, '  ', t => t, 3).map(r => r.item)).toEqual(TITLES.slice(0, 3));
  });
});

describe('search queries', () => {
  test('words, "quoted phrases" and #tags', () => {
    expect(parseQuery('mars "close approach" #orbits Venus')).toEqual({ terms: ['mars', 'close approach', 'venus'], tags: ['orbits'] });
  });
  test('a lone # or #2x is a word, not a tag; empty quotes are ignored', () => {
    expect(parseQuery('# #2x ""')).toEqual({ terms: ['#', '#2x'], tags: [] });
  });
});

const NOTES: SearchNote[] = [
  { id: 'a', title: 'ISS', body: 'The station orbits at about 400 km.\nIts orbit is tilted 51.6 degrees.\nSee [[Planets]].', updated: 3, tags: ['spaceflight'] },
  { id: 'b', title: "Kepler's laws", body: 'Planets move on ellipses. The closer a planet, the faster it moves. #orbits', updated: 2, tags: ['orbits'] },
  { id: 'c', title: 'Planets', body: 'Mercury, Venus, Earth, Mars. Mars has a close approach every 26 months. #orbits', updated: 1, tags: ['orbits'] },
];

describe('full-text search', () => {
  test('every word must appear, in any order, in the title or text', () => {
    expect(searchNotes(NOTES, 'orbit tilted').map(h => h.id)).toEqual(['a']);
    expect(searchNotes(NOTES, 'planet faster').map(h => h.id)).toEqual(['b']);
    expect(searchNotes(NOTES, 'pluto')).toEqual([]);
  });
  test('quoted text must appear as written', () => {
    expect(searchNotes(NOTES, '"close approach"').map(h => h.id)).toEqual(['c']);
    expect(searchNotes(NOTES, '"approach close"')).toEqual([]);
  });
  test('#tags filter, alone or with words', () => {
    expect(searchNotes(NOTES, '#orbits').map(h => h.id).sort()).toEqual(['b', 'c']);
    expect(searchNotes(NOTES, '#orbits mars').map(h => h.id)).toEqual(['c']);
    expect(searchNotes(NOTES, '#spaceflight mars')).toEqual([]);
  });
  test('title matches rank first, then more matches, then recent edits', () => {
    expect(searchNotes(NOTES, 'planet')[0].id).toBe('c');
  });
  test('snippets show the matching line with the words marked', () => {
    const [hit] = searchNotes(NOTES, '51.6');
    expect(hit.snippets).toHaveLength(1);
    const s = hit.snippets[0];
    expect(s.text).toBe('Its orbit is tilted 51.6 degrees.');
    expect(s.text.slice(...s.ranges[0])).toBe('51.6');
  });
  test('long lines are cut at word boundaries around the match', () => {
    const body = 'word '.repeat(60) + 'needle ' + 'tail '.repeat(60);
    const [s] = snippets(body, [[300, 306]], 3, 60);
    expect(s.text).toContain('needle');
    expect(s.text.length).toBeLessThanOrEqual(62);
    expect(s.lead && s.tail).toBe(true);
    expect(s.text.startsWith(' ')).toBe(false);
  });
  test('at most three snippets per note, without overlaps', () => {
    const body = Array.from({ length: 10 }, (_, i) => `line ${i} has the star in it`).join('\n');
    const [hit] = searchNotes([{ id: 'x', title: 'x', body, updated: 0, tags: [] }], 'star');
    expect(hit.count).toBe(10);
    expect(hit.snippets).toHaveLength(3);
  });
});

describe('highlighting is safe', () => {
  test('text is escaped and only the matches are wrapped', () => {
    expect(markup('a <b>orbit</b> & more', [[5, 10]], esc)).toBe('a &lt;b&gt;<mark>orbit</mark>&lt;/b&gt; &amp; more');
  });
  test('a note with HTML in it comes back as text', () => {
    const [hit] = searchNotes([{ id: 'x', title: '<img src=x onerror=alert(1)>', body: 'orbit <script>alert(1)</script>', updated: 0, tags: [] }], 'orbit');
    const html = markup(hit.snippets[0].text, hit.snippets[0].ranges, esc) + markup(hit.title, hit.titleRanges, esc);
    expect(html).not.toMatch(/<(?!\/?mark>)/);
  });
  test('ranges running past the text are trimmed rather than breaking the markup', () => {
    expect(markup('abc', [[1, 2], [2, 9], [7, 9]], esc)).toBe('a<mark>bc</mark>');
  });
});
