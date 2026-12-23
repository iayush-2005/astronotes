// The palette: one dialog with three modes, like Obsidian's quick switcher (Ctrl+O), command palette
// (Ctrl+P) and search (Ctrl+Shift+F). Built on the browser's own <dialog>, which keeps focus inside,
// closes on Esc and hides the page behind it from screen readers. The list follows the ARIA combobox
// pattern: focus stays in the text box and arrow keys move the highlighted option.
import { markup, type Range, type Snippet } from '../lib/search';
import { esc } from '../lib/util';
import './palette.css';

export type Mode = 'notes' | 'commands' | 'search';
export interface PaletteItem {
  label: string;
  ranges?: Range[];
  hint?: string;           // shown on the right: a shortcut, or when the note was edited
  snippets?: Snippet[];    // search mode: matching lines
  create?: boolean;        // the "new note" item, which Shift+Enter also picks
  group?: string;          // a heading shown above the first item of a group, e.g. "By meaning"
  run(): void;
}
export interface PaletteSource {
  label: string; placeholder: string; empty: (query: string) => string; items(query: string): PaletteItem[];
  /** More results that take a moment (AI search); added below the first ones when they arrive. */
  more?(query: string, shown: PaletteItem[]): Promise<PaletteItem[]>;
}
export interface Palette { open(mode: Mode, query?: string): void; close(): void; readonly isOpen: boolean; readonly mode: Mode }

const MODES: Mode[] = ['notes', 'commands', 'search'];
const FOOT: Record<Mode, string> = {
  notes: '↑↓ move · Enter open · Shift+Enter new note · Esc close',
  commands: '↑↓ move · Enter run · Esc close',
  search: '↑↓ move · Enter open · words, "a phrase", #tag · Esc close',
};

export function createPalette(sources: Record<Mode, PaletteSource>): Palette {
  const dlg = document.createElement('dialog');
  dlg.className = 'palette';
  dlg.setAttribute('aria-label', 'Search notes and commands');
  dlg.innerHTML = `
    <div class="pal-modes" role="group" aria-label="Look for">${MODES.map(m => `<button type="button" data-mode="${m}" aria-pressed="false">${esc(sources[m].label)}</button>`).join('')}</div>
    <input class="pal-input" type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" autocomplete="off" spellcheck="false">
    <ul class="pal-list" id="pal-list" role="listbox" aria-label="Results"></ul>
    <p class="pal-foot"></p>
    <p class="pal-sr" role="status" aria-live="polite"></p>`;
  document.body.appendChild(dlg);
  const input = dlg.querySelector<HTMLInputElement>('.pal-input')!;
  const list = dlg.querySelector<HTMLUListElement>('.pal-list')!;
  const foot = dlg.querySelector<HTMLElement>('.pal-foot')!;
  const status = dlg.querySelector<HTMLElement>('.pal-sr')!;

  let mode: Mode = 'notes', items: PaletteItem[] = [], active = 0, returnTo: HTMLElement | null = null, statusTimer = 0, asked = 0;

  const option = (it: PaletteItem, i: number) => {
    const snips = (it.snippets ?? []).map(s => `<span class="pal-snip">${s.lead ? '…' : ''}${markup(s.text, s.ranges, esc)}${s.tail ? '…' : ''}</span>`).join('');
    const head = it.group && (i === 0 || items[i - 1].group !== it.group) ? `<li class="pal-group" role="presentation">${esc(it.group)}</li>` : '';
    return `${head}<li id="pal-opt-${i}" role="option" aria-selected="${i === active}" class="${it.create ? 'pal-create' : ''}" data-i="${i}">
      <span class="pal-row"><span class="pal-label">${markup(it.label, it.ranges ?? [], esc)}</span>${it.hint ? `<span class="pal-hint">${esc(it.hint)}</span>` : ''}</span>${snips}</li>`;
  };
  const highlight = (i: number) => {
    if (!items.length) { input.removeAttribute('aria-activedescendant'); return; }
    active = (i + items.length) % items.length;
    list.querySelectorAll('[role=option]').forEach(li => li.setAttribute('aria-selected', String(li.id === `pal-opt-${active}`)));
    input.setAttribute('aria-activedescendant', `pal-opt-${active}`);
    list.querySelector(`#pal-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  };
  const render = () => {
    const q = input.value, src = sources[mode], ask = ++asked;
    items = src.items(q);
    active = 0;
    list.innerHTML = items.length ? items.map(option).join('') : `<li class="pal-empty" role="presentation">${esc(src.empty(q))}</li>`;
    highlight(0);
    if (src.more && q.trim()) {
      src.more(q, items).then(extra => {
        if (ask !== asked || !dlg.open || !extra.length) return;      // typed on, or closed: drop late answers
        const keep = active; items = items.concat(extra);
        list.innerHTML = items.map(option).join(''); highlight(keep);
        status.textContent = `${items.length} result${items.length === 1 ? '' : 's'}`;
      }).catch(() => {});
    }
    // Say how many results there are, after typing pauses, so screen readers aren't flooded.
    clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => { status.textContent = items.length ? `${items.length} result${items.length === 1 ? '' : 's'}` : sources[mode].empty(q); }, 350);
  };
  const setMode = (m: Mode) => {
    mode = m;
    dlg.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    input.placeholder = sources[m].placeholder;
    input.setAttribute('aria-label', sources[m].placeholder);
    foot.textContent = FOOT[m];
    render();
  };
  const pick = (i: number, create = false) => {
    const it = create ? items.find(x => x.create) : items[i];
    if (!it) return;
    returnTo = null;                  // the action decides where focus goes next
    dlg.close();
    it.run();
  };

  input.addEventListener('input', render);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); highlight(Math.min(items.length - 1, active + 8)); }
    else if (e.key === 'PageUp') { e.preventDefault(); highlight(Math.max(0, active - 8)); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); pick(active, e.shiftKey && mode === 'notes'); }
  });
  list.addEventListener('mousemove', e => { const li = (e.target as HTMLElement).closest<HTMLElement>('[role=option]'); if (li && +li.dataset.i! !== active) highlight(+li.dataset.i!); });
  list.addEventListener('click', e => { const li = (e.target as HTMLElement).closest<HTMLElement>('[role=option]'); if (li) pick(+li.dataset.i!); });
  dlg.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-mode]');
    if (b) { setMode(b.dataset.mode as Mode); input.focus(); return; }
    if (e.target === dlg) dlg.close();          // a click on the dimmed backdrop
  });
  // Keys pressed in the palette are the palette's: Esc closes it (the browser does that) but must not
  // also reach the app, where Esc cancels an edit in progress.
  dlg.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });
  dlg.addEventListener('close', () => { clearTimeout(statusTimer); const r = returnTo; returnTo = null; if (r && r.isConnected) r.focus(); });

  return {
    get isOpen() { return dlg.open; },
    get mode() { return mode; },
    open(m, query = '') {
      if (!dlg.open) { returnTo = document.activeElement as HTMLElement | null; dlg.showModal(); }
      input.value = query;
      setMode(m);
      input.focus();
      input.select();
    },
    close() { if (dlg.open) dlg.close(); },
  };
}

/** Wrap each occurrence of the search words in a rendered note in <mark>, and show the first. */
export function highlightIn(root: Element, terms: string[]): number {
  const words = terms.map(t => t.toLowerCase()).filter(Boolean);
  if (!words.length) return 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => n.parentElement?.closest('mark, script, style, .katex, canvas') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let count = 0;
  for (const node of nodes) {
    const text = node.data, low = text.toLowerCase();
    const hits: Range[] = [];
    for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) hits.push([i, i + w.length]);
    if (!hits.length) continue;
    hits.sort((a, b) => a[0] - b[0]);
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const [a, b] of hits) {
      if (a < at) continue;
      frag.append(text.slice(at, a));
      const m = document.createElement('mark'); m.className = 'search-hit'; m.textContent = text.slice(a, b); frag.append(m);
      at = b; count++;
    }
    frag.append(text.slice(at));
    node.replaceWith(frag);
  }
  root.querySelector('mark.search-hit')?.scrollIntoView({ block: 'center' });
  return count;
}
