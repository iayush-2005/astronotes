import { describe, expect, test } from 'vitest';
import { normFolder, folderOfPath, folderTree, allFolders, renameFolder, sortNotes, dailyTitle, fillTemplate, mentionRanges, unlinkedMentions, linkFirstMention } from './organize';

const N = (id: string, title: string, updated: number, folder?: string, body = '') => ({ id, title, body, updated, folder });

describe('folders', () => {
  test('folder paths are cleaned: no empty, dot, hidden or unsafe parts', () => {
    expect(normFolder(' Astro / Planets/ ')).toBe('Astro/Planets');
    expect(normFolder('../../etc')).toBe('etc');
    expect(normFolder('.obsidian/x')).toBe('obsidian/x');
    expect(normFolder('a\\b//c')).toBe('a/b/c');
    expect(normFolder('Bad:*?"<>|name')).toBe('Badname');
    expect(normFolder('1/2/3/4/5/6/7/8')).toBe('1/2/3/4/5/6');
    expect(normFolder(42)).toBe(''); expect(normFolder(undefined)).toBe('');
    expect(folderOfPath('A/B/note.md')).toBe('A/B'); expect(folderOfPath('note.md')).toBe('');
  });
  test('the tree nests folders, counts notes below each, and sorts folders by name', () => {
    const t = folderTree([N('1', 'a', 1), N('2', 'b', 2, 'Astro/Planets'), N('3', 'c', 3, 'Astro'), N('4', 'd', 4, 'astro/planets')], ['Empty']);
    expect(t.folders.map(f => f.name)).toEqual(['Astro', 'Empty']);
    const astro = t.folders[0];
    expect(astro.count).toBe(3); expect(astro.notes.map(n => n.id)).toEqual(['3']);
    expect(astro.folders[0].notes.map(n => n.id)).toEqual(['4', '2']);   // same folder whatever the case
    expect(t.count).toBe(4); expect(t.folders[1].count).toBe(0);
  });
  test('allFolders lists parents too', () => {
    expect(allFolders([N('1', 'a', 1, 'A/B/C')], ['Z'])).toEqual(['A', 'A/B', 'A/B/C', 'Z']);
  });
  test('renaming a folder moves its subfolders with it', () => {
    expect(renameFolder('Astro/Planets', 'Astro', 'Space')).toBe('Space/Planets');
    expect(renameFolder('astro', 'Astro', 'Space')).toBe('Space');
    expect(renameFolder('Astronomy', 'Astro', 'Space')).toBe('Astronomy');   // a different folder
    expect(renameFolder('Astro/Moon', 'Astro', '')).toBe('Moon');            // deleting: up one level
  });
});

describe('sorting', () => {
  const list = [N('1', 'beta', 2), N('2', 'Alpha', 3), N('3', 'note 10', 1), N('4', 'note 9', 4)];
  test('recent, oldest and title (natural order, any case)', () => {
    expect(sortNotes(list, 'recent').map(n => n.id)).toEqual(['4', '2', '1', '3']);
    expect(sortNotes(list, 'oldest').map(n => n.id)).toEqual(['3', '1', '2', '4']);
    expect(sortNotes(list, 'title').map(n => n.title)).toEqual(['Alpha', 'beta', 'note 9', 'note 10']);
  });
});

describe('daily notes and templates', () => {
  const now = new Date(2026, 11, 17, 20, 5);
  test('daily title is the local date', () => expect(dailyTitle(now)).toBe('2026-12-17'));
  test('template fields are filled; embeds like {{orbit}} are left alone', () => {
    expect(fillTemplate('# {{title}} on {{date}} at {{time}} ({{weekday}}, {{longdate}}) {{orbit}} {{ DATE }}', { title: 'Log', now }))
      .toBe('# Log on 2026-12-17 at 20:05 (Thursday, 17 December 2026) {{orbit}} 2026-12-17');
  });
});

describe('unlinked mentions', () => {
  test('whole words, any case, outside code, links and URLs', () => {
    const body = 'Mars is red. mars again. Marshmallow no. `Mars` code. [[Mars]] linked. [x](https://mars.example/Mars) and https://x.y/Mars\n```\nMars\n```';
    expect(mentionRanges(body, 'Mars').map(([a, b]) => body.slice(a, b))).toEqual(['Mars', 'mars']);
    expect(mentionRanges('Io is a moon', 'Io')).toEqual([]);            // titles under 3 letters are ignored
  });
  test('lists the notes that mention a title, most mentions first, not the note itself', () => {
    const target = N('t', "Kepler's laws", 1, '', "Kepler's laws are three");
    const res = unlinkedMentions([target, N('a', 'A', 1, '', "about kepler's laws"), N('b', 'B', 1, '', "Kepler's laws, Kepler's laws"), N('c', 'C', 1, '', "[[Kepler's laws]]")], target);
    expect(res.map(r => [r.note.id, r.count])).toEqual([['b', 2], ['a', 1]]);
    expect(res[1].snippet).toContain("kepler's laws");
  });
  test('linking keeps the words as written', () => {
    expect(linkFirstMention('See Mars and Mars.', 'Mars')).toBe('See [[Mars]] and Mars.');
    expect(linkFirstMention('see mars', 'Mars')).toBe('see [[Mars|mars]]');
    expect(linkFirstMention('`Mars` only', 'Mars')).toBe('`Mars` only');
  });
});
