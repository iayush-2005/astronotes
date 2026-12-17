/**
 * Small, safe Markdown renderer: escapes everything first, then adds the few tags it allows.
 * Supports headings, lists, tasks, quotes, tables, code, $math$, [[wiki links]], #tags and {{embeds}}.
 */
import { esc, unesc } from './util';

export interface MarkdownOptions {
  /** True when a note with this title exists (missing links render orange). */
  noteExists: (title: string) => boolean;
  /** KaTeX, if loaded; math falls back to raw TeX without it. */
  katex?: () => { renderToString(src: string, opts: object): string } | undefined;
}

export function createMarkdown(opts: MarkdownOptions) {
  function mathHTML(src: string, display: boolean): string {
    const k = opts.katex && opts.katex();
    if (k) { try { return k.renderToString(src, { throwOnError: false, displayMode: display }); } catch { /* fall through */ } }
    return `<code class="math-raw">${esc(src)}</code>`;
  }
  function inline(s: string): string {
    const keep: string[] = [], K = (h: string) => '\u0000' + (keep.push(h) - 1) + '\u0000';
    s = s.replace(/`([^`]+)`/g, (_m, c) => K(`<code>${esc(c)}</code>`));
    s = s.replace(/\$([^$\n]+)\$/g, (_m, c) => K(mathHTML(c, false)));
    s = esc(s);
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, t, a) => K(`<a href="#" class="wl${opts.noteExists(unesc(t)) ? '' : ' missing'}" data-note="${t}">${a || t}</a>`));
    s = s.replace(/!\[([^\]]*)\]\((https:\/\/[^)\s"]+)\)/g, (_m, t, u: string) => K(`<img src="${u}" alt="${t}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`));
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|#[\w-]+)\)/g, (_m, t, u: string) => K(u[0] === '#' ? `<a href="${u}">${t}</a>` : `<a href="${u}" target="_blank" rel="noopener">${t}</a>`));
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|\s)#([a-z][\w-]*)/gi, (_m, p, t: string) => p + K(`<a href="#" class="tag" data-tag="${t.toLowerCase()}">#${t}</a>`));
    while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => keep[+i]);
    return s;
  }
  const isBlock = (l: string) => /^(```|\$\$|#{1,3}\s|>|\s*[-*]\s+|\s*\d+\.\s+|\||---+\s*$|\{\{)/.test(l);
  function md(src: string, base = 0): string {
    const L = src.replace(/\r/g, '').split('\n'), out: string[] = [];
    let i = 0;
    while (i < L.length) {
      const line = L[i];
      if (!line.trim()) { i++; continue; }
      let m: RegExpMatchArray | null;
      if (/^```/.test(line)) { const buf: string[] = []; i++; while (i < L.length && !/^```/.test(L[i])) buf.push(L[i++]); i++; out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); continue; }
      if (/^\$\$/.test(line)) {
        const first = line.slice(2);
        if (first.trim().endsWith('$$')) { out.push(mathHTML(first.trim().slice(0, -2), true)); i++; continue; }
        const buf = [first]; i++;
        while (i < L.length && !/\$\$\s*$/.test(L[i])) buf.push(L[i++]);
        if (i < L.length) buf.push(L[i].replace(/\$\$\s*$/, ''));
        i++; out.push(mathHTML(buf.join('\n'), true)); continue;
      }
      if ((m = line.match(/^\{\{\s*(orbit|chart:kepler)\s*\}\}\s*$/))) { out.push(`<figure class="embed" data-kind="${m[1]}"><canvas></canvas><figcaption></figcaption></figure>`); i++; continue; }
      if ((m = line.match(/^(#{1,3})\s+(.*)/))) { const lv = Math.min(3, m[1].length + 1); out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); i++; continue; }
      if (/^---+\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^>/.test(line)) { const buf: string[] = []; const s0 = i; while (i < L.length && /^>/.test(L[i])) buf.push(L[i++].replace(/^>\s?/, '')); out.push(`<blockquote>${md(buf.join('\n'), base + s0)}</blockquote>`); continue; }
      if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\./.test(line), items: string[] = [];
        while (i < L.length && /^\s*([-*]|\d+\.)\s+/.test(L[i])) {
          const txt = L[i].replace(/^\s*([-*]|\d+\.)\s+/, ''), t = txt.match(/^\[( |x|X)\]\s+(.*)/);
          items.push(t ? `<li class="task"><label><input type="checkbox" data-line="${base + i}"${t[1] !== ' ' ? ' checked' : ''}>${inline(t[2])}</label></li>` : `<li>${inline(txt)}</li>`);
          i++;
        }
        out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`); continue;
      }
      if (/^\|/.test(line) && /^\|?\s*:?-{2,}/.test(L[i + 1] || '')) {
        const cells = (r: string) => r.trim().replace(/^\||\|$/g, '').split('|').map(x => x.trim());
        const head = cells(line); i += 2; const rows: string[][] = [];
        while (i < L.length && /^\|/.test(L[i])) rows.push(cells(L[i++]));
        out.push(`<div class="tablewrap"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      const buf: string[] = [];
      while (i < L.length && L[i].trim() && !(buf.length && isBlock(L[i]))) buf.push(L[i++]);
      out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    }
    return out.join('\n');
  }
  return { md, inline };
}

export const stripCode = (b: string): string => b.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
export const tagsOf = (b: string): string[] => [...new Set([...stripCode(b).matchAll(/(^|\s)#([a-z][\w-]*)/gi)].map(m => m[2].toLowerCase()))];
export const linksOf = (b: string): string[] => [...stripCode(b).matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map(m => m[1].trim().toLowerCase());
