import { describe, expect, test } from 'vitest';
import { words, Index, suggest, addTags, INBOX } from './autosort';

let t = 0;
const N = (title: string, folder: string, body: string) => ({ id: title, title, folder, body, updated: ++t });
const library = [
  N('Mars', 'Planets', 'Mars is the red planet with a thin carbon dioxide atmosphere, two small moons Phobos and Deimos, and the giant volcano Olympus Mons. #planets #mars'),
  N('Venus', 'Planets', 'Venus has a thick carbon dioxide atmosphere and the hottest planet surface; it rotates backwards. Brightest planet in the evening sky. #planets'),
  N('Jupiter', 'Planets', 'Jupiter is the largest planet, a gas giant with the Great Red Spot storm and four Galilean moons seen in small telescopes. #planets'),
  N('ISS', 'Spaceflight', 'The International Space Station orbits Earth every 93 minutes; crew arrive on Soyuz and Crew Dragon spacecraft. #spaceflight'),
  N('Chandrayaan-3', 'Spaceflight', 'ISRO landed Chandrayaan-3 near the lunar south pole; the Vikram lander and Pragyan rover worked for one lunar day. #spaceflight #isro'),
  N('Artemis II', 'Spaceflight', 'Artemis II sends a crew of four around the Moon on the Orion spacecraft launched by the SLS rocket. #spaceflight'),
  N('Dobsonian', 'Telescopes', 'A Dobsonian telescope is a Newtonian reflector on a simple alt-azimuth mount; big aperture for the money. Collimate the mirror. #telescopes #gear'),
  N('Eyepieces', 'Telescopes', 'Eyepiece focal length sets magnification: telescope focal length divided by eyepiece focal length. Wide field eyepieces help. #telescopes #gear'),
  N('Today', 'Daily', 'Telescope telescope telescope eyepiece mirror aperture'),
  N('Log template', 'Templates', 'Planets planets spacecraft crew'),
];
const ask = (note: { id: string; title: string; folder?: string; body: string; updated: number }) => {
  const all = [...library, note];
  return suggest(new Index().update(all), all, note.id);
};

describe('words', () => {
  test('lower case, no stop words, light stemming, accents and links removed', () => {
    expect(words('The Moons of Jupiter are orbiting; Pragyán rover https://x.y/z')).toEqual(['moon', 'jupiter', 'orbit', 'pragyan', 'rover']);
  });
});

describe('folder suggestions', () => {
  test('a new note goes where similar notes live', () => {
    expect(ask(N('Saturn', INBOX, 'Saturn is a gas giant planet with bright rings and many moons; Titan has a thick atmosphere.')).folder).toBe('Planets');
    expect(ask(N('Gaganyaan', INBOX, 'ISRO plans to fly a crew of three on the Gaganyaan spacecraft into Earth orbit, a first Indian crewed spaceflight.')).folder).toBe('Spaceflight');
    expect(ask(N('Barlow lens', INBOX, 'A Barlow lens doubles the eyepiece magnification of a telescope without changing eyepieces.')).folder).toBe('Telescopes');
  });
  test('a clear match is "sure" (safe to file automatically) and says why', () => {
    const s = ask(N('Saturn', INBOX, 'Saturn is a gas giant planet with bright rings and many moons; Titan has a thick atmosphere.'));
    expect(s.sure).toBe(true);
    expect(s.because.length).toBeGreaterThan(0);
    expect(s.because.every(t => ['Mars', 'Venus', 'Jupiter'].includes(t))).toBe(true);
  });
  test('nothing is suggested for a note unlike the rest, or for one too short to judge', () => {
    expect(ask(N('Groceries', INBOX, 'Buy rice, lentils, coffee and bread on the way home.')).folder).toBeNull();
    const short = ask(N('Hmm', INBOX, 'moons'));
    expect(short.sure).toBe(false);
  });
  test('a note that sits between two folders is never filed automatically', () => {
    const s = ask(N('Crew to Mars', INBOX, 'A crew spacecraft to Mars: the red planet has a thin carbon dioxide atmosphere; Orion and Crew Dragon carry astronauts.'));
    expect(s.sure).toBe(false);
  });
  test('links count: a note linking to notes in a folder leans to it', () => {
    const s = ask(N('Watch list', INBOX, 'Things to look at: [[Mars]] and [[Venus]] this month.'));
    expect(s.folder).toBe('Planets'); expect(s.linked.sort()).toEqual(['Mars', 'Venus']);
  });
  test('Inbox, Daily and Templates are never suggested', () => {
    const s = ask(N('Eyepiece notes', INBOX, 'telescope eyepiece mirror aperture'));
    expect([s.folder, ...s.others.map(o => o.folder)]).not.toContain('Daily');
    expect([s.folder, ...s.others.map(o => o.folder)]).not.toContain('Templates');
  });
  test('tags come from the closest notes, never ones the note already has', () => {
    const s = ask(N('Saturn', INBOX, 'Saturn is a gas giant planet with bright rings and many moons. #planets'));
    expect(s.tags).not.toContain('planets');
    expect(ask(N('Moon lander', INBOX, 'ISRO lander and rover near the lunar south pole, a crew-less spaceflight to the Moon.')).tags).toContain('spaceflight');
  });
  test('with no folders yet there is nothing to suggest', () => {
    const lone = [N('A', '', 'planets moons rings'), N('B', INBOX, 'planets moons rings')];
    expect(suggest(new Index().update(lone), lone, 'B').folder).toBeNull();
  });
  test('the index follows edits and deletions', () => {
    const idx = new Index(), notes = [...library, N('Saturn', INBOX, 'gas giant planet with rings and moons')];
    idx.update(notes);
    const edited = notes.map(n => n.id === 'Saturn' ? { ...n, body: 'ISRO crew spacecraft orbit spaceflight', updated: 999 } : n).filter(n => n.id !== 'Mars');
    expect(suggest(idx.update(edited), edited, 'Saturn').folder).toBe('Spaceflight');
  });
});

describe('adding tags', () => {
  test('to an existing tag line, or on a new line at the end; no duplicates', () => {
    expect(addTags('Text\n\n#a', ['b', 'a'])).toBe('Text\n\n#a #b\n');
    expect(addTags('Text', ['b'])).toBe('Text\n\n#b\n');
    expect(addTags('', ['b'])).toBe('#b\n');
    expect(addTags('Text #a', ['a'])).toBe('Text #a');
    expect(addTags('x', ['bad tag', '1x'])).toBe('x');
  });
});
