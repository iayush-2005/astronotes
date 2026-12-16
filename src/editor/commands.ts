// Formatting shortcuts and suggestions for the note editor. Pure functions on editor state, so they
// are unit-tested without a browser (src/editor/editor.test.ts).
import { EditorSelection, type StateCommand } from '@codemirror/state';
import type { CompletionSource } from '@codemirror/autocomplete';

/**
 * Ctrl+B / Ctrl+I: wrap each selection in `mark` (** or *), or unwrap it if it already is.
 * With nothing selected, insert a pair and put the cursor between them.
 */
export const toggleWrap = (mark: string): StateCommand => ({ state, dispatch }) => {
  const w = mark.length;
  const tx = state.changeByRange(range => {
    const before = state.sliceDoc(range.from - w, range.from), after = state.sliceDoc(range.to, range.to + w);
    const inner = state.sliceDoc(range.from, range.to);
    // A single * right next to another * is part of **bold**, not italics.
    const lone = w > 1 || (state.sliceDoc(range.from - 2, range.from - 1) !== '*' && state.sliceDoc(range.to + 1, range.to + 2) !== '*');
    if (before === mark && after === mark && lone) {
      return { changes: [{ from: range.from - w, to: range.from }, { from: range.to, to: range.to + w }], range: EditorSelection.range(range.from - w, range.to - w) };
    }
    if (inner.length >= 2 * w && inner.startsWith(mark) && inner.endsWith(mark)) {
      return { changes: { from: range.from, to: range.to, insert: inner.slice(w, -w) }, range: EditorSelection.range(range.from, range.to - 2 * w) };
    }
    return {
      changes: [{ from: range.from, insert: mark }, { from: range.to, insert: mark }],
      range: range.empty ? EditorSelection.cursor(range.from + w) : EditorSelection.range(range.from + w, range.to + w),
    };
  });
  dispatch(state.update(tx, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
};

/** Ctrl+K: turn the selection into a link and select the address placeholder to type over. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const URL = 'https://';
  const tx = state.changeByRange(range => {
    const label = state.sliceDoc(range.from, range.to);
    const insert = `[${label}](${URL})`;
    const sel = label ? EditorSelection.range(range.from + label.length + 3, range.from + label.length + 3 + URL.length) : EditorSelection.cursor(range.from + 1);
    return { changes: { from: range.from, to: range.to, insert }, range: sel };
  });
  dispatch(state.update(tx, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
};

/** After `[[`, suggest note titles; picking one completes the link. */
export const wikiLinkCompletion = (titles: () => string[]): CompletionSource => ctx => {
  const m = ctx.matchBefore(/\[\[[^[\]|\n]*$/);
  if (!m) return null;
  const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === ']]';
  return {
    from: m.from + 2,
    options: titles().map(t => ({ label: t, type: 'note', apply: closed ? t : t + ']]' })),
    validFor: /^[^[\]|\n]*$/,
  };
};

/** After `#` (at a line start or after a space), suggest tags already used in any note. */
export const tagCompletion = (tags: () => string[]): CompletionSource => ctx => {
  const m = ctx.matchBefore(/(?:^|\s)#[A-Za-z][\w-]*$/) ?? (ctx.explicit ? ctx.matchBefore(/(?:^|\s)#$/) : null);
  if (!m) return null;
  const hash = m.text.indexOf('#');
  return { from: m.from + hash + 1, options: tags().map(t => ({ label: t, type: 'tag' })), validFor: /^[A-Za-z][\w-]*$/ };
};
