// Live preview: Markdown formats as you type. Headings grow, bold is bold, links read as links, and
// the markup characters (#, **, [[ ]], `, $) are hidden on every line except the one being edited,
// where they come back so they can be changed. Built on CodeMirror's syntax tree; no extra libraries.
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import { Facet, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNodeRef } from '@lezer/common';

/** Whether a note title exists, for colouring wiki links (blue) and missing ones (orange). */
export const noteExists = Facet.define<(title: string) => boolean, (title: string) => boolean>({
  combine: values => values[0] ?? (() => true),
});

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });
const line = (cls: string) => Decoration.line({ class: cls });
const M = {
  strong: mark('cm-lp-strong'), em: mark('cm-lp-em'), code: mark('cm-lp-code'), strike: mark('cm-lp-strike'),
  link: mark('cm-lp-link'), url: mark('cm-lp-url'), tag: mark('cm-lp-tag'), math: mark('cm-lp-math'), embed: mark('cm-lp-embed'),
  wl: mark('cm-lp-wl'), wlMissing: mark('cm-lp-wl cm-lp-missing'), muted: mark('cm-lp-muted'),
};

/** A task's checkbox. Visual only, so the editor stays one text box for screen readers; the hidden
 *  text says whether the task is done. A click toggles it (see the mousedown handler below). */
class TaskBox extends WidgetType {
  constructor(readonly done: boolean) { super(); }
  eq(other: TaskBox) { return other.done === this.done; }
  toDOM() {
    const box = document.createElement('span');
    box.className = 'cm-lp-task' + (this.done ? ' cm-lp-done' : '');
    box.innerHTML = `<span class="cm-lp-sr">${this.done ? '[done]' : '[to do]'} </span><span class="cm-lp-box" aria-hidden="true"></span>`;
    return box;
  }
  ignoreEvent() { return false; }
}
class Bullet extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'cm-lp-bullet'; s.textContent = '•'; return s; }
}
const BULLET = Decoration.replace({ widget: new Bullet() });

/** Line numbers that hold a cursor or selection, while the editor has focus. */
function activeLines(view: EditorView): Set<number> {
  const out = new Set<number>();
  if (!view.hasFocus) return out;
  for (const r of view.state.selection.ranges) {
    const a = view.state.doc.lineAt(r.from).number, b = view.state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

function build(view: EditorView): DecorationSet {
  const { state } = view, doc = state.doc, exists = state.facet(noteExists);
  const active = activeLines(view);
  const isActive = (pos: number) => active.has(doc.lineAt(pos).number);
  const out: Range<Decoration>[] = [];
  const add = (d: Decoration, from: number, to: number) => { if (to > from) out.push(d.range(from, to)); };
  const hideIfIdle = (from: number, to: number) => { if (!isActive(from)) add(hide, from, to); };
  const text = (n: { from: number; to: number }) => state.sliceDoc(n.from, n.to);

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter: (n: SyntaxNodeRef) => {
        const name = n.name;
        const heading = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(name);
        if (heading) { out.push(line(`cm-lp-h cm-lp-h${heading[1]}`).range(doc.lineAt(n.from).from)); return; }
        switch (name) {
          case 'HeaderMark': {
            const after = state.sliceDoc(n.to, n.to + 1) === ' ' ? 1 : 0;
            if (doc.lineAt(n.from).from === n.from) hideIfIdle(n.from, n.to + after); else hideIfIdle(n.from, n.to);
            return;
          }
          case 'StrongEmphasis': add(M.strong, n.from, n.to); return;
          case 'Emphasis': add(M.em, n.from, n.to); return;
          case 'Strikethrough': add(M.strike, n.from, n.to); return;
          case 'InlineCode': add(M.code, n.from, n.to); return;
          case 'EmphasisMark': case 'StrikethroughMark': case 'InlineMathMark': hideIfIdle(n.from, n.to); return;
          case 'CodeMark':
            if (n.node.parent?.name === 'InlineCode') hideIfIdle(n.from, n.to); else add(M.muted, n.from, n.to);
            return;
          case 'CodeInfo': add(M.muted, n.from, n.to); return;
          case 'FencedCode': case 'CodeBlock': {
            const first = doc.lineAt(n.from).number, last = doc.lineAt(n.to).number;
            for (let k = first; k <= last; k++) out.push(line('cm-lp-codeblock').range(doc.line(k).from));
            return false;
          }
          case 'Blockquote': {
            const first = doc.lineAt(n.from).number, last = doc.lineAt(n.to).number;
            for (let k = first; k <= last; k++) out.push(line('cm-lp-quote').range(doc.line(k).from));
            return;
          }
          case 'QuoteMark': {
            const after = state.sliceDoc(n.to, n.to + 1) === ' ' ? 1 : 0;
            if (isActive(n.from)) add(M.muted, n.from, n.to); else add(hide, n.from, n.to + after);
            return;
          }
          case 'HorizontalRule': out.push(line('cm-lp-hr').range(doc.lineAt(n.from).from)); if (!isActive(n.from)) add(mark('cm-lp-hr-text'), n.from, n.to); return;
          case 'Link': {
            const marks = n.node.getChildren('LinkMark'), url = n.node.getChild('URL');
            if (marks.length < 2) return;
            add(M.link, marks[0].to, marks[1].from);
            if (!url) return;                                   // reference-style link: leave as typed
            if (isActive(n.from)) { add(M.muted, marks[1].from, n.to); return; }
            add(hide, marks[0].from, marks[0].to);
            add(hide, marks[1].from, n.to);
            return false;
          }
          case 'ListMark': {
            const item = n.node.parent, task = item?.getChild('Task')?.getChild('TaskMarker');
            if (task) {
              const done = /x/i.test(text(task));
              if (isActive(n.from)) { add(M.muted, n.from, n.to); return; }
              out.push(Decoration.replace({ widget: new TaskBox(done) }).range(n.from, task.to));
              if (done) add(mark('cm-lp-done-text'), task.to, doc.lineAt(task.to).to);
              return;
            }
            if (item?.parent?.name === 'BulletList' && !isActive(n.from)) { out.push(BULLET.range(n.from, n.to)); return; }
            add(M.muted, n.from, n.to);
            return;
          }
          case 'WikiLink': {
            const target = n.node.getChild('WikiLinkTarget'), alias = n.node.getChild('WikiLinkAlias');
            const ok = target ? exists(text(target).trim()) : true;
            add(ok ? M.wl : M.wlMissing, n.from, n.to);
            if (isActive(n.from)) return false;
            if (alias) { add(hide, n.from, alias.from); add(hide, alias.to, n.to); }
            else { add(hide, n.from, n.from + 2); add(hide, n.to - 2, n.to); }
            return false;
          }
          case 'HashTag': add(M.tag, n.from, n.to); return;
          case 'InlineMath': add(M.math, n.from, n.to); return;
          case 'Embed': add(M.embed, n.from, n.to); return;
          case 'URL': if (n.node.parent?.name !== 'Link') add(M.url, n.from, n.to); return;
        }
      },
    });
  }
  return Decoration.set(out, true);
}

/** Toggle the task whose checkbox was clicked: the first [ ] or [x] at or after `pos` on its line. */
function toggleTaskAt(view: EditorView, pos: number): boolean {
  const ln = view.state.doc.lineAt(pos);
  const rel = ln.text.slice(pos - ln.from).search(/\[[ xX]\]/);
  if (rel < 0) return false;
  const at = pos + rel + 1, done = /[xX]/.test(view.state.sliceDoc(at, at + 1));
  view.dispatch({ changes: { from: at, to: at + 1, insert: done ? ' ' : 'x' }, userEvent: 'input.toggle' });
  return true;
}

export const livePreview = [
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = build(u.view);
    }
  }, {
    decorations: v => v.decorations,
    eventHandlers: {
      mousedown(e, view) {
        const box = (e.target as HTMLElement).closest?.('.cm-lp-task');
        if (!box) return false;
        e.preventDefault();
        return toggleTaskAt(view, view.posAtDOM(box));
      },
    },
  }),
];
