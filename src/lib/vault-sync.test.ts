import { describe, expect, test } from 'vitest';
import { reconcile, fileNameFor, uniquePath, titleFromPath, type VNote, type VState, type VFile } from './vault-sync';

/** A folder in memory that behaves like the real one: every write gets a new, later file time. */
class Disk {
  files = new Map<string, { text: string; mtime: number }>();
  trash: string[] = [];
  clock = 10_000;
  /** What the vault code gives reconcile: unchanged files (same time as last sync) are not read. */
  list(state: VState): VFile[] {
    const known = new Map(Object.values(state).map(s => [s.path, s.mtime]));
    return [...this.files].map(([path, f]) => ({ path, mtime: f.mtime, text: known.get(path) === f.mtime ? null : f.text }));
  }
  edit(path: string, text: string) { this.files.set(path, { text, mtime: ++this.clock }); }
  apply(plan: ReturnType<typeof reconcile>) {
    for (const w of plan.writes) { this.files.set(w.path, { text: w.text, mtime: ++this.clock }); plan.state[w.id].mtime = this.clock; }
    for (const p of plan.removes) this.files.delete(p);
    for (const p of plan.trash) { this.files.delete(p); this.trash.push(p); }
  }
}
let seq = 0;
const newId = () => 'f' + ++seq;
function sync(notes: VNote[], disk: Disk, state: VState, now?: number) {
  const plan = reconcile({ local: notes, files: disk.list(state), state, newId, now });
  disk.apply(plan);
  return plan;
}
const note = (id: string, title: string, body: string, updated = 1000, sample = false): VNote => ({ id, title, body, updated, ...(sample ? { sample } : {}) });
const titles = (ns: VNote[]) => ns.map(n => n.title).sort();
/** After any sync, syncing again must change nothing. */
function settled(notes: VNote[], disk: Disk, state: VState) {
  const again = reconcile({ local: notes, files: disk.list(state), state, newId });
  expect({ w: again.writes, t: again.trash, r: again.removes, a: again.added, u: again.updated, x: again.removed }).toEqual({ w: [], t: [], r: [], a: 0, u: 0, x: 0 });
}

describe('file names', () => {
  test('characters that are not allowed in file names become dashes', () => {
    expect(fileNameFor('Mars: a/b\\c*?"<>|')).toBe('Mars- a-b-c------.md');
  });
  test('no hidden files, no trailing dots, no Windows device names, never empty', () => {
    expect(fileNameFor('.secret')).toBe('secret.md');
    expect(fileNameFor('../../etc/passwd')).toBe('etc-passwd.md');            // no way out of the folder
    expect(fileNameFor('Notes...')).toBe('Notes.md');
    expect(fileNameFor('CON')).toBe('CON_.md');
    expect(fileNameFor('   ')).toBe('Untitled note.md');
  });
  test('other languages and emoji are kept; very long titles are shortened', () => {
    expect(fileNameFor('Mangalyaan मंगलयान 🚀')).toBe('Mangalyaan मंगलयान 🚀.md');
    expect(fileNameFor('x'.repeat(300)).length).toBe(123);
  });
  test('names already taken (ignoring case) get a number', () => {
    expect(uniquePath('', 'Mars.md', new Set(['mars.md', 'mars (2).md']))).toBe('Mars (3).md');
    expect(uniquePath('Planets/', 'Mars.md', new Set(['mars.md']))).toBe('Planets/Mars.md');
    expect(titleFromPath('Planets/Inner/Mars.md')).toBe('Mars');
  });
});

describe('opening a folder', () => {
  test('an empty folder receives every note, but not untouched samples', () => {
    const disk = new Disk(), notes = [note('a', 'Mars', 'red'), note('s', 'Start here', 'sample', 900, true)];
    const plan = sync(notes, disk, {});
    expect([...disk.files.keys()]).toEqual(['Mars.md']);
    expect(titles(plan.notes)).toEqual(['Mars']);
    settled(plan.notes, disk, plan.state);
  });
  test('an existing folder (subfolders too) comes in as notes; the app\'s own notes go out to it', () => {
    const disk = new Disk(); disk.edit('Planets/Venus.md', 'hot'); disk.edit('Moon.md', 'phases'); disk.edit('.obsidian/x.md', 'never listed by the real scan');
    disk.files.delete('.obsidian/x.md');
    const plan = sync([note('a', 'Mars', 'red')], disk, {});
    expect(titles(plan.notes)).toEqual(['Mars', 'Moon', 'Venus']);
    expect(plan.added).toBe(2);
    expect(disk.files.get('Mars.md')!.text).toBe('red');
    settled(plan.notes, disk, plan.state);
  });
  test('the same note on both sides is linked, not doubled; a different one with the same name keeps both', () => {
    const disk = new Disk(); disk.edit('Mars.md', 'red'); disk.edit('Venus.md', 'from the folder');
    const plan = sync([note('a', 'Mars', 'red'), note('b', 'Venus', 'from the app')], disk, {});
    expect(titles(plan.notes)).toEqual(['Mars', 'Venus', 'Venus (from this browser)']);
    expect(disk.files.get('Venus.md')!.text).toBe('from the folder');
    expect(disk.files.get('Venus (from this browser).md')!.text).toBe('from the app');
    settled(plan.notes, disk, plan.state);
  });
});

describe('keeping in step', () => {
  function start() { const disk = new Disk(); const p = sync([note('a', 'Mars', 'red'), note('b', 'Venus', 'hot')], disk, {}); return { disk, notes: p.notes, state: p.state }; }
  test('an edit in the app is written to its file', () => {
    const { disk, notes, state } = start();
    const p = sync(notes.map(n => n.id === 'a' ? { ...n, body: 'red and dusty', updated: 50_000 } : n), disk, state);
    expect(disk.files.get('Mars.md')!.text).toBe('red and dusty');
    settled(p.notes, disk, p.state);
  });
  test('an edit made in another program shows up in the app', () => {
    const { disk, notes, state } = start();
    disk.edit('Venus.md', 'hot, edited in Zed');
    const p = sync(notes, disk, state);
    expect(p.notes.find(n => n.id === 'b')!.body).toBe('hot, edited in Zed');
    expect(p.updated).toBe(1); expect(p.writes).toEqual([]);
    settled(p.notes, disk, p.state);
  });
  test('saving a file without changing it (only its time) changes nothing', () => {
    const { disk, notes, state } = start();
    disk.edit('Venus.md', 'hot');
    const p = sync(notes, disk, state);
    expect([p.updated, p.writes.length]).toEqual([0, 0]);
  });
  test('edited on both sides: the newer edit stays and the other is kept as a conflict copy', () => {
    const { disk, notes, state } = start();
    disk.edit('Mars.md', 'from Zed');                               // file time ~10 003
    const p = sync(notes.map(n => n.id === 'a' ? { ...n, body: 'from the app', updated: 99_999 } : n), disk, state);
    expect(p.notes.find(n => n.id === 'a')!.body).toBe('from the app');
    expect(p.conflicts).toEqual([{ title: 'Mars', copy: 'Mars (conflict copy)' }]);
    expect(disk.files.get('Mars (conflict copy).md')!.text).toBe('from Zed');
    expect(disk.files.get('Mars.md')!.text).toBe('from the app');
    settled(p.notes, disk, p.state);
  });
  test('…and when the file is newer, the file wins and the app\'s version is the copy', () => {
    const { disk, notes, state } = start();
    disk.clock = 500_000; disk.edit('Mars.md', 'newer in Zed');
    const p = sync(notes.map(n => n.id === 'a' ? { ...n, body: 'older in app', updated: 20_000 } : n), disk, state);
    expect(p.notes.find(n => n.id === 'a')!.body).toBe('newer in Zed');
    expect(disk.files.get('Mars (conflict copy).md')!.text).toBe('older in app');
    settled(p.notes, disk, p.state);
  });
  test('renaming a note renames its file (and keeps its folder)', () => {
    const disk = new Disk(); disk.edit('Planets/Mars.md', 'red');
    const p0 = sync([], disk, {});
    const p = sync(p0.notes.map(n => ({ ...n, title: 'Mars, the red planet', updated: 90_000 })), disk, p0.state);
    expect([...disk.files.keys()]).toEqual(['Planets/Mars, the red planet.md']);
    settled(p.notes, disk, p.state);
  });
  test('deleting a note moves its file to .trash; nothing is lost', () => {
    const { disk, notes, state } = start();
    const p = sync(notes.filter(n => n.id !== 'b'), disk, state);
    expect(disk.trash).toEqual(['Venus.md']);
    expect([...disk.files.keys()]).toEqual(['Mars.md']);
    settled(p.notes, disk, p.state);
  });
  test('Undo after a delete puts the file back in its subfolder, even if checks ran in between', () => {
    const disk = new Disk(); disk.edit('Missions/Mangalyaan.md', 'Mars orbiter');
    const p0 = sync([], disk, {}, 0), n = p0.notes[0];
    const p1 = sync([], disk, p0.state, 1000);                     // deleted in the app: to .trash
    const p2 = sync([], disk, p1.state, 5000);                     // a check while the toast shows
    const p3 = sync([n], disk, p2.state, 8000);                    // Undo
    expect(disk.trash).toEqual(['Missions/Mangalyaan.md']);
    expect(disk.files.get('Missions/Mangalyaan.md')!.text).toBe('Mars orbiter');
    expect(p3.notes.map(x => x.id)).toEqual([n.id]);
    settled(p3.notes, disk, p3.state);
  });
  test('…and is forgotten after ten minutes', () => {
    const disk = new Disk(); disk.edit('Old.md', 'x');
    const p0 = sync([], disk, {}, 0), p1 = sync([], disk, p0.state, 1000);
    expect(Object.keys(sync([], disk, p1.state, 1000 + 11 * 60_000).state)).toEqual([]);
  });
  test('a note deleted in the app comes back if its file was edited elsewhere afterwards', () => {
    const { disk, notes, state } = start();
    disk.edit('Venus.md', 'edited after the delete');
    const p = sync(notes.filter(n => n.id !== 'b'), disk, state);
    expect(disk.trash).toEqual([]);
    expect(p.notes.find(n => n.id === 'b')!.body).toBe('edited after the delete');
  });
  test('a file deleted elsewhere removes its note, unless the note was edited since', () => {
    const { disk, notes, state } = start();
    disk.files.delete('Venus.md'); disk.files.delete('Mars.md');
    const p = sync(notes.map(n => n.id === 'a' ? { ...n, body: 'kept: edited here', updated: 70_000 } : n), disk, state);
    expect(titles(p.notes)).toEqual(['Mars']);
    expect(p.removed).toBe(1);
    expect(disk.files.get('Mars.md')!.text).toBe('kept: edited here');
    settled(p.notes, disk, p.state);
  });
  test('a file renamed elsewhere becomes the note under its new name', () => {
    const { disk, notes, state } = start();
    const f = disk.files.get('Venus.md')!; disk.files.delete('Venus.md'); disk.files.set('Venus, morning star.md', { ...f, mtime: ++disk.clock });
    const p = sync(notes, disk, state);
    expect(titles(p.notes)).toEqual(['Mars', 'Venus, morning star']);
    settled(p.notes, disk, p.state);
  });
  test('titles that make the same file name still get separate files', () => {
    const disk = new Disk();
    const p = sync([note('a', 'A/B', 'one'), note('b', 'A-B', 'two')], disk, {});
    expect([...disk.files.keys()].sort()).toEqual(['A-B (2).md', 'A-B.md']);
    settled(p.notes, disk, p.state);
  });
  test('two files with the same name in different subfolders both arrive, with distinct titles', () => {
    const disk = new Disk(); disk.edit('2026/Log.md', 'a'); disk.edit('2027/Log.md', 'b');
    const p = sync([], disk, {});
    expect(titles(p.notes)).toEqual(['Log', 'Log (2)']);
    settled(p.notes, disk, p.state);
  });
});

describe('folders (v2 milestone 9)', () => {
  test('a note in a folder is written into that subfolder; files in subfolders come in with their folder', () => {
    const disk = new Disk(); disk.edit('Astro/Planets/Mars.md', 'red');
    const p = sync([{ ...note('a', 'Log', 'x'), folder: 'Daily' }], disk, {});
    expect([...disk.files.keys()].sort()).toEqual(['Astro/Planets/Mars.md', 'Daily/Log.md']);
    expect(p.notes.find(n => n.title === 'Mars')?.folder).toBe('Astro/Planets');
    settled(p.notes, disk, p.state);
  });
  test('moving a note in the app moves its file; moving it to the top level moves it out', () => {
    const disk = new Disk();
    let p = sync([note('a', 'Mars', 'red')], disk, {});
    p = sync(p.notes.map(n => ({ ...n, folder: 'Planets', updated: 2000 })), disk, p.state);
    expect([...disk.files.keys()]).toEqual(['Planets/Mars.md']); expect(p.removes).toEqual(['Mars.md']);
    settled(p.notes, disk, p.state);
    p = sync(p.notes.map(n => ({ ...n, folder: '' })), disk, p.state);
    expect([...disk.files.keys()]).toEqual(['Mars.md']);
    settled(p.notes, disk, p.state);
  });
  test('notes saved before folders existed keep the subfolder their file is in (nothing moves)', () => {
    const disk = new Disk(); disk.edit('Odd: name/Mars.md', 'red');
    const p1 = sync([], disk, {});
    const old = p1.notes.map(({ folder, ...n }) => n);          // as stored by version m8: no folder field
    const p2 = sync(old, disk, p1.state);
    expect(p2.writes).toEqual([]); expect(p2.removes).toEqual([]);
    expect(p2.notes[0].folder).toBe('Odd name');
  });
  test('Undo after deleting a note in a folder puts the file back in that folder', () => {
    const disk = new Disk();
    let p = sync([{ ...note('a', 'Mars', 'red'), folder: 'Planets' }], disk, {});
    const kept = p.notes;
    p = sync([], disk, p.state, 50_000);
    expect(disk.trash).toEqual(['Planets/Mars.md']);
    p = sync(kept, disk, p.state, 60_000);
    expect([...disk.files.keys()]).toEqual(['Planets/Mars.md']);
  });
});
