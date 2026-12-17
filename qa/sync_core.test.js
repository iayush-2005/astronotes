// Unit tests for the sync merge logic. Run: node --test qa/sync_core.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// public/sync-core.js is a classic browser script; load it the way the page does, with a CommonJS-style hook.
const mod = { exports: {} };
new Function('module', readFileSync(new URL('../public/sync-core.js', import.meta.url), 'utf8'))(mod);
const { merge, cleanRemote, sameSet } = mod.exports;

const N = (id, title, body, updated) => ({ id, title, body, updated });
const T0 = 1_800_000_000_000;
const ids = r => r.notes.map(n => n.id).sort();

test('first sync: local notes upload, remote notes download', () => {
  const r = merge({ local: [N('a', 'A', 'x', T0)], remote: [N('b', 'B', 'y', T0)] });
  assert.deepEqual(ids(r), ['a', 'b']);
  assert.deepEqual(r.base, { a: T0, b: T0 });
  assert.equal(r.conflicts.length, 0);
});

test('only local edited since last sync: local wins even if remote stamp is newer-looking', () => {
  const base = { a: T0 };
  const r = merge({ local: [N('a', 'A', 'edited here', T0 + 5)], remote: [N('a', 'A', 'x', T0)], base });
  assert.equal(r.notes[0].body, 'edited here');
});

test('only remote edited since last sync: remote wins', () => {
  const base = { a: T0 };
  const r = merge({ local: [N('a', 'A', 'x', T0)], remote: [N('a', 'A', 'edited there', T0 + 9)], base });
  assert.equal(r.notes[0].body, 'edited there');
});

test('both edited differently: newer stays, older kept as a conflict copy', () => {
  const base = { a: T0 };
  const r = merge({ local: [N('a', 'A', 'laptop', T0 + 10)], remote: [N('a', 'A', 'phone', T0 + 20)], base });
  assert.equal(r.notes.find(n => n.id === 'a').body, 'phone');
  const copy = r.notes.find(n => n.id === `a-c${T0 + 10}`);
  assert.equal(copy.body, 'laptop');
  assert.equal(copy.title, 'A (conflict copy)');
  assert.equal(r.conflicts.length, 1);
});

test('conflict copy is not duplicated when the other device merges the same pair', () => {
  const base = { a: T0 };
  const first = merge({ local: [N('a', 'A', 'laptop', T0 + 10)], remote: [N('a', 'A', 'phone', T0 + 20)], base });
  const second = merge({ local: [N('a', 'A', 'phone', T0 + 20)], remote: first.notes, base: { a: T0 + 20 } });
  assert.equal(second.notes.filter(n => n.title.includes('conflict copy')).length, 1);
});

test('both edited to identical text: no conflict copy', () => {
  const r = merge({ local: [N('a', 'A', 'same', T0 + 1)], remote: [N('a', 'A', 'same', T0 + 2)], base: { a: T0 } });
  assert.equal(r.notes.length, 1);
  assert.equal(r.conflicts.length, 0);
});

test('deletion spreads to the other device', () => {
  const r = merge({ local: [N('a', 'A', 'x', T0)], remote: [], base: { a: T0 }, remoteTombs: { a: T0 + 100 } });
  assert.equal(r.notes.length, 0);
  assert.equal(r.tombs.a, T0 + 100);
});

test('an edit made after the deletion brings the note back and clears the tombstone', () => {
  const r = merge({ local: [N('a', 'A', 'rescued', T0 + 200)], remote: [], base: { a: T0 }, remoteTombs: { a: T0 + 100 } });
  assert.equal(r.notes[0].body, 'rescued');
  assert.equal(r.tombs.a, undefined);
});

test('local deletion is not undone by the stale remote copy', () => {
  const r = merge({ local: [], remote: [N('a', 'A', 'x', T0)], base: { a: T0 }, localTombs: { a: T0 + 50 } });
  assert.equal(r.notes.length, 0);
});

test('note missing remotely without a tombstone is re-uploaded (self-heals a lost write)', () => {
  const r = merge({ local: [N('a', 'A', 'x', T0)], remote: [], base: { a: T0 } });
  assert.deepEqual(ids(r), ['a']);
});

test('tombstones older than 90 days are pruned', () => {
  const now = T0 + 100 * 864e5;
  const r = merge({ local: [], remote: [], localTombs: { old: T0, fresh: now - 864e5 }, now });
  assert.deepEqual(Object.keys(r.tombs), ['fresh']);
});

test('merge is idempotent: merging the result again changes nothing', () => {
  const base = { a: T0, b: T0 };
  const once = merge({ local: [N('a', 'A', 'l', T0 + 3), N('b', 'B', 'y', T0)], remote: [N('a', 'A', 'r', T0 + 4), N('c', 'C', 'z', T0)], base });
  const twice = merge({ local: once.notes, remote: once.notes, base: once.base, localTombs: once.tombs, remoteTombs: once.tombs });
  assert.ok(sameSet(once.notes, twice.notes));
  assert.equal(twice.conflicts.length, 0);
});

test('cleanRemote drops malformed or hostile entries', () => {
  const dirty = { notes: [N('ok', 'T', 'b', T0), { id: 5, title: 'x', body: 'y', updated: T0 }, N('ok', 'dup', 'b', T0),
    { id: 'n', title: 'x', body: 'y', updated: 'soon' }, null, { id: 'p', title: {}, body: 'y', updated: T0 }],
    tombs: { good: T0, bad: 'x', ['z'.repeat(500)]: T0 } };
  const c = cleanRemote(dirty);
  assert.deepEqual(c.notes.map(n => n.id), ['ok']);
  assert.deepEqual(Object.keys(c.tombs), ['good']);
  assert.deepEqual(cleanRemote('not json').notes, []);
});

test('folders (v2 milestone 9): a move syncs like an edit; cleaned; folder-only clashes make no copy', () => {
  const moved = { ...N('a', 'A', 'x', T0 + 5), folder: 'Astro/Planets' };
  const r = merge({ local: [moved], remote: [N('a', 'A', 'x', T0)], base: { a: T0 } });
  assert.equal(r.notes[0].folder, 'Astro/Planets');
  assert.equal(sameSet([N('a', 'A', 'x', T0)], r.notes), false);      // so it is uploaded
  const both = merge({ local: [{ ...N('a', 'A', 'x', T0 + 5), folder: 'One' }], remote: [{ ...N('a', 'A', 'x', T0 + 9), folder: 'Two' }], base: { a: T0 } });
  assert.equal(both.notes.length, 1); assert.equal(both.notes[0].folder, 'Two'); assert.equal(both.conflicts.length, 0);
  const c = cleanRemote({ notes: [{ ...N('a', 'A', 'x', T0), folder: '  ' }, { ...N('b', 'B', 'y', T0), folder: { evil: 1 } }, { ...N('c', 'C', 'z', T0), folder: 'Daily' }] });
  assert.deepEqual(c.notes.map(n => n.folder), [undefined, undefined, 'Daily']);
});
