// Pane layout: which panes exist, the default arrangement, and checks on a saved layout.
// Pure functions, no DOM and no Dockview import, so they run in unit tests and cost nothing on phones.

export type PaneId = 'files' | 'note' | 'orbits' | 'live' | 'graph' | 'sky' | 'asteroids';
/** The app's three sections; the Files and Note panes together make up "notes". */
/** 'nasa' is the header link; its two panes, 'sky' and 'asteroids', are each shown or hidden on their own. */
export type ViewId = 'notes' | 'orbits' | 'live' | 'graph' | 'nasa' | 'sky' | 'asteroids';

export interface PaneDef { id: PaneId; title: string; view: ViewId | null; minWidth: number }

export const PANES: readonly PaneDef[] = [
  { id: 'files', title: 'Files', view: null, minWidth: 220 },
  { id: 'note', title: 'Note', view: 'notes', minWidth: 320 },
  { id: 'orbits', title: 'Orbits', view: 'orbits', minWidth: 300 },
  { id: 'live', title: 'Live data', view: 'live', minWidth: 300 },
  { id: 'graph', title: 'Graph', view: 'graph', minWidth: 300 },
  { id: 'sky', title: 'Sky today', view: 'sky', minWidth: 300 },
  { id: 'asteroids', title: 'Asteroids', view: 'asteroids', minWidth: 320 },
];
export const PANE_IDS = PANES.map(p => p.id) as readonly PaneId[];
export const isPaneId = (x: unknown): x is PaneId => typeof x === 'string' && (PANE_IDS as readonly string[]).includes(x);

/** Panes to open, in order, when the header link for a view is used. */
export const PANES_FOR_VIEW: Record<ViewId, PaneId[]> = { notes: ['files', 'note'], orbits: ['orbits'], live: ['live'], graph: ['graph'], nasa: ['asteroids', 'sky'], sky: ['sky'], asteroids: ['asteroids'] };

export const LAYOUT_KEY = 'astronotes.layout.v1';
/** Layouts are small (a few KB); anything bigger is not ours. */
export const MAX_LAYOUT_CHARS = 50_000;
/** Below this width the app keeps one section at a time, as on phones. */
export const DOCK_MIN_WIDTH = 900;

/** One step of the default arrangement: a pane, and where it goes relative to an earlier one. */
export interface DefaultStep { id: PaneId; ref?: PaneId; direction?: 'left' | 'right' | 'above' | 'below' | 'within'; width?: number; inactive?: boolean }

/** Files on the left, the note in the middle with Graph behind it, Orbits on the right with Live data, Sky today and Asteroids behind it. */
export function defaultLayout(viewportWidth: number): DefaultStep[] {
  const files = Math.round(Math.min(300, Math.max(240, viewportWidth * 0.2)));
  const right = Math.round(Math.max(360, viewportWidth * 0.36));
  return [
    { id: 'note' },
    { id: 'files', ref: 'note', direction: 'left', width: files },
    { id: 'orbits', ref: 'note', direction: 'right', width: right },
    { id: 'live', ref: 'orbits', direction: 'within', inactive: true },
    { id: 'graph', ref: 'note', direction: 'within', inactive: true },
    { id: 'sky', ref: 'orbits', direction: 'within', inactive: true },
    { id: 'asteroids', ref: 'orbits', direction: 'within', inactive: true },
  ];
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Accept a saved layout only if it is plainly one of ours: Dockview's shape, every panel a known
 * pane, no duplicates, and nothing that opens other windows. Anything else returns null and the
 * caller falls back to the default arrangement, so a damaged or hand-edited value can't break the app.
 */
export function sanitizeLayout(raw: unknown): Record<string, unknown> | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > MAX_LAYOUT_CHARS) return null;
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!isObj(data)) return null;
  const { grid, panels } = data;
  if (!isObj(grid) || !isObj(grid.root) || !isObj(panels)) return null;
  if (Array.isArray(data.popoutGroups) && data.popoutGroups.length) return null;
  if (Array.isArray(data.floatingGroups) && data.floatingGroups.length) return null;
  const ids = Object.keys(panels);
  if (!ids.length || ids.length > PANE_IDS.length) return null;
  for (const id of ids) {
    const p = panels[id];
    if (!isPaneId(id) || !isObj(p) || p.id !== id) return null;
    if (p.contentComponent !== undefined && p.contentComponent !== id) return null;
  }
  // Every panel the grid refers to must be listed above, once.
  const seen = new Set<string>();
  let ok = true;
  const walk = (node: unknown, depth: number): void => {
    if (!ok) return;
    if (!isObj(node) || depth > 20) { ok = false; return; }
    if (node.type === 'branch') {
      if (!Array.isArray(node.data)) { ok = false; return; }
      node.data.forEach(child => walk(child, depth + 1));
    } else if (node.type === 'leaf') {
      const views = isObj(node.data) && Array.isArray(node.data.views) ? node.data.views : null;
      if (!views) { ok = false; return; }
      for (const v of views) { if (typeof v !== 'string' || !(v in panels) || seen.has(v)) { ok = false; return; } seen.add(v); }
    } else ok = false;
  };
  walk(grid.root, 0);
  if (!ok || seen.size !== ids.length) return null;
  return data;
}
