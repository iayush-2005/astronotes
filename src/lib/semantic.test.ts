import { describe, expect, test } from 'vitest';
import { plain, passages, hashKey, dot, rank, related, PASSAGE_CHARS, MAX_PASSAGES } from './semantic';

const v = (...x: number[]) => { const a = Float32Array.from(x), n = Math.hypot(...a) || 1; return a.map(y => y / n); };

describe('text for the model', () => {
  test('Markdown marks, code, embeds and link brackets are removed; link words kept', () => {
    expect(plain('## Mars\n- [x] see [[Mars|the red planet]] and [NASA](https://nasa.gov)\n```\ncode\n```\n{{orbit}} `x` **bold**'))
      .toBe('Mars\nsee the red planet and NASA\n\n bold');
  });
  test('each passage starts with the title and stays short; long notes are capped', () => {
    const long = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} about the red planet and its two moons, Phobos and Deimos.`).join('\n\n');
    const p = passages({ id: 'a', title: 'Mars', body: long, updated: 1 });
    expect(p.length).toBe(MAX_PASSAGES);
    expect(p.every(x => x.text.startsWith('Mars\n') && x.text.length <= PASSAGE_CHARS + 10)).toBe(true);
    const huge = passages({ id: 'b', title: 'T', body: 'word '.repeat(2000), updated: 1 });
    expect(huge.every(x => x.text.length <= PASSAGE_CHARS + 5)).toBe(true);
    expect(passages({ id: 'c', title: 'Empty', body: '', updated: 1 })).toEqual([{ noteId: 'c', key: hashKey('Empty'), text: 'Empty' }]);
  });
  test('keys change with the text and only with the text', () => {
    const a = passages({ id: 'a', title: 'Mars', body: 'red', updated: 1 })[0].key;
    expect(passages({ id: 'z', title: 'Mars', body: 'red', updated: 9 })[0].key).toBe(a);
    expect(passages({ id: 'a', title: 'Mars', body: 'Red', updated: 1 })[0].key).not.toBe(a);
    expect(hashKey('ab')).not.toBe(hashKey('ba'));
  });
});

describe('ranking', () => {
  const vecs = new Map([
    ['m1', { noteId: 'mars', vec: v(1, 0.1, 0), text: 'Mars\nthe red planet' }],
    ['m2', { noteId: 'mars', vec: v(0.2, 1, 0), text: 'Mars\nmoons' }],
    ['i1', { noteId: 'iss', vec: v(0, 0, 1), text: 'ISS\nspace station' }],
    ['j1', { noteId: 'jup', vec: v(0.7, 0.7, 0), text: 'Jupiter\ngiant planet' }],
  ]);
  test('closest meaning first, using each note\'s best passage', () => {
    const hits = rank(v(1, 0, 0), vecs, new Map());
    expect(hits.map(h => h.id)).toEqual(['mars', 'jup']);
    expect(hits[0].passage).toBe('Mars\nthe red planet');
  });
  test('an exact word match is kept even when the meaning is far, and breaks ties', () => {
    const hits = rank(v(1, 0, 0), vecs, new Map([['iss', 1]]));
    expect(hits.map(h => h.id)).toContain('iss');
    expect(rank(v(1, 1, 0), vecs, new Map([['jup', 1]]))[0].id).toBe('jup');
  });
  test('dot of normalised vectors is the cosine', () => { expect(dot(v(1, 0), v(1, 1))).toBeCloseTo(Math.SQRT1_2, 5); });
  test('related notes: closest by the note\'s average passage, not itself, above a floor', () => {
    expect(related('mars', vecs).map(r => r.id)).toEqual(['jup']);
    expect(related('nope', vecs)).toEqual([]);
  });
});
