import { describe, expect, it } from 'vitest';
import { createMarkdown, linksOf, tagsOf } from './markdown';

const { md } = createMarkdown({ noteExists: t => t.toLowerCase() === 'planets' });
const tagsIn = (html: string) => [...html.matchAll(/<([a-z0-9]+)[\s>]/g)].map(m => m[1]);
/** Attribute names and values of every real tag (values are always double-quoted by the renderer). */
const attrsIn = (html: string) => [...html.matchAll(/<[a-z][a-z0-9]*((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>/gi)]
  .flatMap(m => [...m[1].matchAll(/\s([a-z-]+)(?:="([^"]*)")?/gi)].map(a => ({ name: a[1].toLowerCase(), value: a[2] ?? '' })));

describe('markdown', () => {
  it('links existing notes in blue and missing notes in orange', () => {
    const html = md('See [[Planets]] and [[Nowhere]].');
    expect(html).toContain('class="wl" data-note="Planets"');
    expect(html).toContain('class="wl missing" data-note="Nowhere"');
  });
  it('numbers task checkboxes by source line', () => {
    expect(md('Intro\n\n- [ ] one\n- [x] two')).toMatch(/data-line="2">.*data-line="3" checked/);
  });
  it('renders tables, quotes, code and embeds', () => {
    const html = md('| a | b |\n|---|---|\n| 1 | 2 |\n\n> quoted\n\n```\n<b>raw</b>\n```\n\n{{orbit}}');
    expect(html).toContain('<table>'); expect(html).toContain('<blockquote>');
    expect(html).toContain('&lt;b&gt;raw&lt;/b&gt;'); expect(html).toContain('data-kind="orbit"');
  });
  it('never emits script, img, iframe, event handlers or javascript: links', () => {
    const attacks = ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '[x](javascript:alert(1))',
      '[[<svg onload=alert(1)>]]', '"><iframe src=javascript:alert(1)>', '`</code><img src=x onerror=alert(1)>`',
      '| <img src=x onerror=1> | x |\n|---|---|\n| a | b |', '$\\href{javascript:alert(1)}{x}$', '#<b>tag'];
    for (const a of attacks) {
      const html = md(a);
      expect(tagsIn(html).filter(t => ['script', 'img', 'iframe', 'svg'].includes(t))).toEqual([]);
      const attrs = attrsIn(html);
      expect(attrs.filter(a => a.name.startsWith('on'))).toEqual([]);                     // no event handlers
      expect(attrs.filter(a => a.name === 'href' && !/^(#|https?:)/.test(a.value))).toEqual([]);  // only safe links
    }
  });
  it('extracts tags and links outside code', () => {
    const body = 'Uses #orbits and [[Planets|the planets]].\n```\n#notatag [[NotALink]]\n```';
    expect(tagsOf(body)).toEqual(['orbits']);
    expect(linksOf(body)).toEqual(['planets']);
  });
});
