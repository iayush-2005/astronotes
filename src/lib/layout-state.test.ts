import { describe, expect, test } from 'vitest';
import { defaultLayout, sanitizeLayout, PANE_IDS, PANES_FOR_VIEW, MAX_LAYOUT_CHARS } from './layout-state';

// A layout Dockview 8.11 actually saved: Files | Note | Orbits above Live data.
const REAL = {"grid":{"root":{"type":"branch","data":[{"type":"leaf","data":{"views":["files"],"activeView":"files","id":"2"},"size":280},{"type":"leaf","data":{"views":["note"],"activeView":"note","id":"1"},"size":616},{"type":"branch","data":[{"type":"leaf","data":{"views":["orbits"],"activeView":"orbits","id":"3"},"size":417},{"type":"leaf","data":{"views":["live"],"activeView":"live","id":"4"},"size":418}],"size":504}],"size":835},"width":1400,"height":835,"orientation":"HORIZONTAL"},"panels":{"note":{"id":"note","contentComponent":"note","title":"Note","minimumWidth":320},"files":{"id":"files","contentComponent":"files","title":"Files","minimumWidth":220},"orbits":{"id":"orbits","contentComponent":"orbits","title":"Orbits","minimumWidth":300},"live":{"id":"live","contentComponent":"live","title":"Live data","minimumWidth":300}},"activeGroup":"4"};
const clone = () => JSON.parse(JSON.stringify(REAL));

describe('default arrangement', () => {
  test('opens every pane exactly once, each placed relative to one placed before it', () => {
    const steps = defaultLayout(1400);
    expect(steps.map(s => s.id).sort()).toEqual([...PANE_IDS].sort());
    steps.forEach((s, i) => { if (s.ref) expect(steps.slice(0, i).map(x => x.id)).toContain(s.ref); });
  });
  test('Files sits left of the note; Graph shares the Note group; Live data shares the Orbits group', () => {
    const steps = defaultLayout(1400);
    expect(steps.find(s => s.id === 'graph')).toMatchObject({ ref: 'note', direction: 'within', inactive: true });
    expect(steps.find(s => s.id === 'files')).toMatchObject({ ref: 'note', direction: 'left' });
    expect(steps.find(s => s.id === 'live')).toMatchObject({ ref: 'orbits', direction: 'within' });
  });
  test('pane widths stay usable on small and very wide screens', () => {
    for (const w of [900, 1280, 3840]) {
      const files = defaultLayout(w).find(s => s.id === 'files')!.width!;
      const right = defaultLayout(w).find(s => s.id === 'orbits')!.width!;
      expect(files).toBeGreaterThanOrEqual(240); expect(files).toBeLessThanOrEqual(300);
      expect(right).toBeGreaterThanOrEqual(360);
    }
  });
  test('every section has panes to open from the header', () => {
    for (const ids of Object.values(PANES_FOR_VIEW)) ids.forEach(id => expect(PANE_IDS).toContain(id));
  });
});

describe('saved layout check', () => {
  test('accepts a layout Dockview saved, as an object or as text', () => {
    expect(sanitizeLayout(REAL)).not.toBeNull();
    expect(sanitizeLayout(JSON.stringify(REAL))).not.toBeNull();
  });
  test('rejects anything that is not a layout', () => {
    for (const v of [null, undefined, 42, 'not json', '[]', '"text"', [], {}, { grid: {}, panels: {} }]) expect(sanitizeLayout(v)).toBeNull();
  });
  test('rejects oversized text without parsing it', () => {
    expect(sanitizeLayout('{' + ' '.repeat(MAX_LAYOUT_CHARS) + '}')).toBeNull();
  });
  test('rejects unknown panes, mismatched ids and foreign components', () => {
    const a = clone(); a.panels.evil = { id: 'evil' }; expect(sanitizeLayout(a)).toBeNull();
    const b = clone(); b.panels.note.id = 'orbits'; expect(sanitizeLayout(b)).toBeNull();
    const c = clone(); c.panels.note.contentComponent = 'script'; expect(sanitizeLayout(c)).toBeNull();
  });
  test('rejects a grid that shows a pane twice, shows an unlisted pane, or leaves a listed pane out', () => {
    const a = clone(); a.grid.root.data[0].data.views = ['note']; expect(sanitizeLayout(a)).toBeNull();
    const b = clone(); delete b.panels.files; expect(sanitizeLayout(b)).toBeNull();
    const c = clone(); c.grid.root.data.splice(0, 1); expect(sanitizeLayout(c)).toBeNull();
  });
  test('rejects floating and pop-out windows, unknown node types and runaway nesting', () => {
    expect(sanitizeLayout({ ...clone(), popoutGroups: [{}] })).toBeNull();
    expect(sanitizeLayout({ ...clone(), floatingGroups: [{}] })).toBeNull();
    const d = clone(); d.grid.root.type = 'iframe'; expect(sanitizeLayout(d)).toBeNull();
    let deep: Record<string, unknown> = { type: 'leaf', data: { views: ['note'] } };
    for (let i = 0; i < 30; i++) deep = { type: 'branch', data: [deep] };
    expect(sanitizeLayout({ grid: { root: deep }, panels: { note: { id: 'note' } } })).toBeNull();
  });
  test('a layout with only some panes open is fine (the rest were closed)', () => {
    const a = clone(); a.grid.root.data.splice(0, 1); delete a.panels.files;
    expect(sanitizeLayout(a)).not.toBeNull();
  });
});
