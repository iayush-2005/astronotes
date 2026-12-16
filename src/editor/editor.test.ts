import { describe, expect, test } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { astroParser } from './markdown-ext';
import { toggleWrap, insertLink, wikiLinkCompletion, tagCompletion } from './commands';
import { astroMarkdown } from './index';
import { tagsOf, linksOf } from '../lib/markdown';

/** Node names (with their text) that the parser finds in `doc`. */
function nodes(doc: string, names: string[]): string[] {
  const out: string[] = [];
  astroParser.parse(doc).iterate({ enter: n => { if (names.includes(n.name)) out.push(`${n.name}:${doc.slice(n.from, n.to)}`); } });
  return out;
}
/** Run a command on `doc`, where ‸ marks the cursor and « » a selection; return the result the same way. */
function run(cmd: (t: { state: EditorState; dispatch: (tr: any) => void }) => boolean, doc: string): string {
  const a = doc.indexOf('«'), b = doc.indexOf('»'), c = doc.indexOf('‸');
  const sel = c >= 0 ? EditorSelection.cursor(c) : EditorSelection.range(a, b - 1);
  const text = doc.replace(/[‸«»]/g, '');
  let state = EditorState.create({ doc: text, selection: sel, extensions: [astroMarkdown] });
  ensureSyntaxTree(state, text.length, 1000);
  cmd({ state, dispatch: tr => { state = tr.state; } });
  const r = state.selection.main, s = state.doc.toString();
  return r.empty ? s.slice(0, r.from) + '‸' + s.slice(r.from) : s.slice(0, r.from) + '«' + s.slice(r.from, r.to) + '»' + s.slice(r.to);
}
function complete(source: (c: CompletionContext) => CompletionResult | null | Promise<CompletionResult | null>, before: string, after = '') {
  const state = EditorState.create({ doc: before + after, selection: { anchor: before.length } });
  return source(new CompletionContext(state, before.length, false)) as CompletionResult | null;
}

describe('AstroNotes syntax in the editor parser', () => {
  test('wiki links, with and without shown text', () => {
    expect(nodes('See [[Planets]] and [[Mars|the red one]].', ['WikiLinkTarget', 'WikiLinkAlias'])).toEqual(['WikiLinkTarget:Planets', 'WikiLinkTarget:Mars', 'WikiLinkAlias:the red one']);
    expect(nodes('[[]] [[a\nb]] [[x', ['WikiLink'])).toEqual([]);
  });
  test('tags follow the same rule as the note list (letter first, after a space)', () => {
    const doc = '#orbits and #solar-system, not a#b or #2x or #';
    expect(nodes(doc, ['HashTag']).map(s => s.slice('HashTag:'.length).toLowerCase())).toEqual(tagsOf(doc).map(t => '#' + t));
  });
  test('nothing inside code counts as a link or tag', () => {
    const doc = '`[[No]] #no`\n\n```\n[[No]] #no\n```\n';
    expect(nodes(doc, ['WikiLink', 'HashTag'])).toEqual([]);
    expect(linksOf(doc)).toEqual([]);
  });
  test('inline maths, and dollar amounts left alone', () => {
    expect(nodes('$E = mc^2$ and $$x$$', ['InlineMath'])).toEqual(['InlineMath:$E = mc^2$', 'InlineMath:$$x$$']);
    expect(nodes('costs $ 5 and $ 6', ['InlineMath'])).toEqual([]);
  });
  test('embeds and GitHub task lists', () => {
    expect(nodes('{{orbit}} {{chart:kepler}} {{other}}', ['Embed'])).toEqual(['Embed:{{orbit}}', 'Embed:{{chart:kepler}}']);
    expect(nodes('- [ ] a\n- [x] b', ['TaskMarker'])).toEqual(['TaskMarker:[ ]', 'TaskMarker:[x]']);
  });
});

describe('formatting shortcuts', () => {
  test('Ctrl+B wraps, unwraps, and inserts a pair at the cursor', () => {
    expect(run(toggleWrap('**'), 'a «word» b')).toBe('a **«word»** b');
    expect(run(toggleWrap('**'), 'a **«word»** b')).toBe('a «word» b');
    expect(run(toggleWrap('**'), 'a «**word**» b')).toBe('a «word» b');
    expect(run(toggleWrap('**'), 'a ‸ b')).toBe('a **‸** b');
  });
  test('Ctrl+I does not mistake bold for italics', () => {
    expect(run(toggleWrap('*'), '«x»')).toBe('*«x»*');
    expect(run(toggleWrap('*'), '*«x»*')).toBe('«x»');
    expect(run(toggleWrap('*'), '**«x»**')).toBe('***«x»***');
  });
  test('Ctrl+K makes a link and selects the address to type over', () => {
    expect(run(insertLink, 'see «NASA» now')).toBe('see [NASA](«https://») now');
    expect(run(insertLink, 'see ‸ now')).toBe('see [‸](https://) now');
  });
});

describe('lists', () => {
  test('Enter continues bullets, numbers and tasks', () => {
    expect(run(insertNewlineContinueMarkup, '- one‸')).toBe('- one\n- ‸');
    expect(run(insertNewlineContinueMarkup, '1. first‸')).toBe('1. first\n2. ‸');
    expect(run(insertNewlineContinueMarkup, '- [x] done‸')).toBe('- [x] done\n- [ ] ‸');
  });
  test('Backspace after an empty bullet removes the bullet (keeping the indent, as CodeMirror does)', () => {
    expect(run(deleteMarkupBackward, '- one\n- ‸')).toBe('- one\n  ‸');
  });
});

describe('suggestions', () => {
  const titles = () => ['Kepler\'s laws', 'Planets'];
  test('[[ offers note titles and closes the link', () => {
    const r = complete(wikiLinkCompletion(titles), 'see [[Kep')!;
    expect(r.from).toBe(6);
    expect(r.options.map(o => o.label)).toEqual(titles());
    expect(r.options[0].apply).toBe('Kepler\'s laws]]');
  });
  test('does not double the closing brackets when they are already there', () => {
    expect(complete(wikiLinkCompletion(titles), 'see [[Pl', ']]')!.options[1].apply).toBe('Planets');
  });
  test('# offers tags after a space, but not inside a word', () => {
    expect(complete(tagCompletion(() => ['orbits']), 'about #orb')!.options.map(o => o.label)).toEqual(['orbits']);
    expect(complete(tagCompletion(() => ['orbits']), 'a#orb')).toBeNull();
    expect(complete(tagCompletion(() => ['orbits']), 'no link here')).toBeNull();
  });
});
