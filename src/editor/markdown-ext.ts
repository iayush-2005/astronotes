// AstroNotes' own Markdown syntax, taught to the Lezer Markdown parser that CodeMirror uses, so the
// editor sees the same things the note renderer does (src/lib/markdown.ts):
//   [[Note]] and [[Note|shown text]]   wiki links
//   #tag                               tags (a letter first, after a space or at the line start)
//   $E = mc^2$                         inline maths
//   {{orbit}}, {{chart:kepler}}        embeds
import type { MarkdownConfig, InlineContext } from '@lezer/markdown';
import { parser as baseParser, GFM } from '@lezer/markdown';

const BRACKET = 91, HASH = 35, DOLLAR = 36, BRACE = 123, NEWLINE = 10;
const isSpace = (c: number) => c === 32 || c === 9 || c === NEWLINE || c === 13;
const isTagStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isTagChar = (c: number) => isTagStart(c) || (c >= 48 && c <= 57) || c === 95 || c === 45;

/** Find `needle` in the inline section from `from`, without crossing a line break. */
function findOnLine(cx: InlineContext, from: number, needle: string): number {
  for (let p = from; p < cx.end; p++) {
    const c = cx.char(p);
    if (c === NEWLINE) return -1;
    if (c === needle.charCodeAt(0) && cx.slice(p, p + needle.length) === needle) return p;
  }
  return -1;
}

export const WikiLink: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiLinkMark', 'WikiLinkTarget', 'WikiLinkAlias'],
  parseInline: [{
    name: 'WikiLink',
    before: 'Link',
    parse(cx, next, pos) {
      if (next !== BRACKET || cx.char(pos + 1) !== BRACKET) return -1;
      const close = findOnLine(cx, pos + 2, ']]');
      if (close < 0) return -1;
      const inner = cx.slice(pos + 2, close);
      if (!inner.trim() || inner.includes('[') || inner.includes(']')) return -1;
      const bar = inner.indexOf('|');
      const tEnd = bar < 0 ? close : pos + 2 + bar;
      const kids = [cx.elt('WikiLinkMark', pos, pos + 2), cx.elt('WikiLinkTarget', pos + 2, tEnd)];
      if (bar >= 0) {
        if (!inner.slice(bar + 1).trim() || inner.slice(0, bar).trim() === '') return -1;
        kids.push(cx.elt('WikiLinkMark', tEnd, tEnd + 1), cx.elt('WikiLinkAlias', tEnd + 1, close));
      }
      kids.push(cx.elt('WikiLinkMark', close, close + 2));
      return cx.addElement(cx.elt('WikiLink', pos, close + 2, kids));
    },
  }],
};

export const HashTag: MarkdownConfig = {
  defineNodes: ['HashTag'],
  parseInline: [{
    name: 'HashTag',
    parse(cx, next, pos) {
      if (next !== HASH || !isTagStart(cx.char(pos + 1))) return -1;
      if (pos > cx.offset && !isSpace(cx.char(pos - 1))) return -1;
      let end = pos + 2;
      while (end < cx.end && isTagChar(cx.char(end))) end++;
      return cx.addElement(cx.elt('HashTag', pos, end));
    },
  }],
};

export const InlineMath: MarkdownConfig = {
  defineNodes: ['InlineMath', 'InlineMathMark'],
  parseInline: [{
    name: 'InlineMath',
    before: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== DOLLAR) return -1;
      const double = cx.char(pos + 1) === DOLLAR;
      const w = double ? 2 : 1;
      if (isSpace(cx.char(pos + w)) || cx.char(pos + w) === DOLLAR) return -1;
      const close = findOnLine(cx, pos + w, double ? '$$' : '$');
      if (close < 0 || close === pos + w || isSpace(cx.char(close - 1))) return -1;
      return cx.addElement(cx.elt('InlineMath', pos, close + w, [cx.elt('InlineMathMark', pos, pos + w), cx.elt('InlineMathMark', close, close + w)]));
    },
  }],
};

export const Embed: MarkdownConfig = {
  defineNodes: ['Embed'],
  parseInline: [{
    name: 'Embed',
    parse(cx, next, pos) {
      if (next !== BRACE || cx.char(pos + 1) !== BRACE) return -1;
      const m = /^\{\{(orbit|chart:kepler)\}\}/.exec(cx.slice(pos, Math.min(cx.end, pos + 20)));
      return m ? cx.addElement(cx.elt('Embed', pos, pos + m[0].length)) : -1;
    },
  }],
};

/** GitHub-flavoured Markdown (tables, task lists, strikethrough) plus AstroNotes' syntax. */
export const astroExtensions = [GFM, WikiLink, HashTag, InlineMath, Embed];
export const astroParser = baseParser.configure(astroExtensions);
