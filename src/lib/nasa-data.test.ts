import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { normalizeApod, normalizeNeoFeed, neoSummary, apodNote, neoNote, safeUrl, validDate, addDays, weekStart, apodUpstream, neoUpstream, APOD_FIRST } from './nasa-data';
import { createMarkdown } from './markdown';

const fixture = (f: string) => JSON.parse(readFileSync(new URL(`../../qa/fixtures/${f}`, import.meta.url), 'utf8'));

describe('dates', () => {
  test('only real days in range are accepted', () => {
    expect(validDate('2026-12-14')).toBe(true);
    expect(validDate('2026-02-30')).toBe(false);
    expect(validDate('1995-06-15')).toBe(false);              // before the first APOD
    expect(validDate(APOD_FIRST)).toBe(true);
    expect(validDate('2026-12-14T00:00')).toBe(false);
    expect(validDate("2026-12-14' OR 1=1")).toBe(false);
  });
  test('weeks start on Monday; a feed asks for seven days', () => {
    expect(weekStart('2026-12-17')).toBe('2026-12-14');
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
    expect(addDays('2026-12-28', 6)).toBe('2027-01-03');
    expect(neoUpstream('K', '2026-12-14')).toContain('start_date=2026-12-14&end_date=2026-12-20');
    expect(apodUpstream('K')).not.toContain('date=');
  });
});

describe('links', () => {
  test('only https survives; pictures only from known hosts', () => {
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AA', 'http://apod.nasa.gov/x.jpg', 'https://user:pw@apod.nasa.gov/x', '//evil.com/x', 42, null]) expect(safeUrl(bad)).toBeNull();
    expect(safeUrl('https://apod.nasa.gov/a.jpg', /(^|\.)nasa\.gov$/)).toBe('https://apod.nasa.gov/a.jpg');
    expect(safeUrl('https://evilnasa.gov.example.com/a.jpg', /(^|\.)nasa\.gov$/)).toBeNull();
  });
});

describe('Astronomy Picture of the Day', () => {
  test('a picture: title, text, credit, photo, full-size photo, page', () => {
    expect(normalizeApod(fixture('apod.json'))).toEqual({
      date: '2026-12-14', title: 'Geminids over the Himalaya', copyright: 'Jane Doe', mediaType: 'image',
      explanation: 'The Geminids peak tonight. Meteors appear to come from a point in Gemini.',
      image: 'https://apod.nasa.gov/apod/image/2612/Geminids_Doe_1024.jpg', hd: 'https://apod.nasa.gov/apod/image/2612/Geminids_Doe_2048.jpg',
      video: null, page: 'https://apod.nasa.gov/apod/ap261214.html',
    });
  });
  test('a video: its thumbnail as the picture and a normal watch link (never an embed)', () => {
    const a = normalizeApod(fixture('apod-video.json'))!;
    expect([a.mediaType, a.image, a.video, a.hd]).toEqual(['video', 'https://img.youtube.com/vi/abc123XYZ_-/0.jpg', 'https://www.youtube.com/watch?v=abc123XYZ_-', null]);
  });
  test('hostile or broken answers are cleaned or refused', () => {
    const evil = normalizeApod({ ...fixture('apod.json'), url: 'javascript:alert(1)', hdurl: 'https://evil.example/x.jpg', title: '<img src=x onerror=alert(1)>', copyright: 'a\u0000b' })!;
    expect([evil.image, evil.hd, evil.title, evil.copyright]).toEqual([null, null, '<img src=x onerror=alert(1)>', 'ab']);  // title stays text; the page escapes it
    for (const bad of [null, 'x', {}, { ...fixture('apod.json'), date: 'yesterday' }, { ...fixture('apod.json'), title: '' }]) expect(normalizeApod(bad)).toBeNull();
    expect(normalizeApod({ ...fixture('apod.json'), explanation: 'x'.repeat(50_000) })!.explanation.length).toBe(6000);
  });
  test('saved as a note: picture, text, credit and source link, which render safely', () => {
    const n = apodNote(normalizeApod(fixture('apod.json'))!);
    expect(n.title).toBe('APOD 2026-12-14: Geminids over the Himalaya');
    const html = createMarkdown({ noteExists: () => false }).md(n.body);
    expect(html).toContain('<img src="https://apod.nasa.gov/apod/image/2612/Geminids_Doe_1024.jpg" alt="Geminids over the Himalaya"');
    expect(html).toContain('href="https://apod.nasa.gov/apod/ap261214.html"');
  });
});

describe('asteroids passing Earth', () => {
  test('a week of approaches, closest first, in lunar distances; non-Earth approaches dropped', () => {
    const list = normalizeNeoFeed(fixture('neo-feed.json'));
    expect(list).toHaveLength(8);
    expect(list.map(n => n.name).slice(0, 2)).toEqual(['433 Eros', '2026 XD']);     // brackets around provisional names removed
    expect(list.every((n, i) => i === 0 || list[i - 1].missKm <= n.missKm)).toBe(true);
    expect(list[0].missLd).toBeCloseTo(0.6, 3);
    expect(list.find(n => n.name === '99942 Apophis')!.hazardous).toBe(true);
  });
  test('summary: count, hazardous, closest, biggest', () => {
    const s = neoSummary(normalizeNeoFeed(fixture('neo-feed.json')));
    expect([s.count, s.hazardous, s.closest!.name, s.biggest!.name]).toEqual([8, 2, '433 Eros', '2026 XC4']);
  });
  test('broken entries are skipped instead of breaking the table', () => {
    const raw = fixture('neo-feed.json');
    raw.near_earth_objects['2026-12-14'].push({ id: 'x', name: 'NaN rock', close_approach_data: [{ orbiting_body: 'Earth', close_approach_date: '2026-12-14', miss_distance: { kilometers: 'lots' }, relative_velocity: { kilometers_per_second: '3' } }], estimated_diameter: { meters: { estimated_diameter_min: 1, estimated_diameter_max: 2 } } });
    raw.near_earth_objects['2026-12-21'] = 'not a list';
    expect(normalizeNeoFeed(raw)).toHaveLength(8);
    expect(normalizeNeoFeed(null)).toEqual([]);
    expect(normalizeNeoFeed({ near_earth_objects: { d: [{}] } })).toEqual([]);
  });
  test('saved as a note: a Markdown table whose names cannot break it', () => {
    const list = normalizeNeoFeed(fixture('neo-feed.json'));
    list[0] = { ...list[0], name: 'Evil | <b>rock</b>' };
    const n = neoNote(list, '2026-12-14');
    expect(n.title).toBe('Asteroids passing Earth, week of 2026-12-14');
    const html = createMarkdown({ noteExists: () => false }).md(n.body);
    expect(html).toContain('<table');
    expect(html).not.toContain('<b>');
    expect((html.match(/<tr/g) || []).length).toBe(9);              // header + 8 rows
  });
});

describe('images in notes', () => {
  const md = createMarkdown({ noteExists: () => false }).md;
  test('![alt](https://…) shows a picture; other addresses stay text', () => {
    expect(md('![A comet](https://apod.nasa.gov/c.jpg)')).toContain('<img src="https://apod.nasa.gov/c.jpg" alt="A comet" loading="lazy"');
    for (const u of ['javascript:alert(1)', 'http://x.test/a.png', 'data:image/png;base64,AA']) expect(md(`![x](${u})`)).not.toContain('<img');
  });
  test('alt text and addresses cannot break out of the tag', () => {
    const html = md('![" onerror="alert(1)](https://x.test/a.png"onerror="alert(2))');
    for (const tag of html.match(/<img\b[^>]*>/g) ?? []) {
      const names = [...tag.matchAll(/\s([\w-]+)="[^"]*"/g)].map(m => m[1]);
      expect(names).toEqual(['src', 'alt', 'loading', 'decoding', 'referrerpolicy']);
      expect(tag.replace(/\s[\w-]+="[^"]*"/g, '')).toBe('<img>');     // nothing outside quoted attributes
    }
  });
});
