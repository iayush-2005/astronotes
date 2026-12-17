// Pane layout for wide screens, built on Dockview (MIT). Loaded on demand by main.ts, so phones
// never download it. The app's existing sections are moved into panes, not rebuilt: their state,
// listeners and canvases carry over, and closing a pane keeps its element for when it reopens.
import { createDockview, themeAbyss, type DockviewApi, type IDockviewPanel } from 'dockview-core';
import 'dockview/dist/styles/dockview.css';
import './dock.css';
import { store } from '../lib/util';
import { PANES, PANES_FOR_VIEW, LAYOUT_KEY, defaultLayout, astroWidth, sanitizeLayout, isPaneId, type PaneId, type ViewId } from '../lib/layout-state';

export interface DockHooks {
  /** The element each pane shows. */
  elements: Record<PaneId, HTMLElement>;
  /** Where a closed pane's element waits (hidden but still in the page, so the app can update it). */
  parking: HTMLElement;
  /** Called whenever the set of visible sections changes. */
  onVisible(view: ViewId, visible: boolean): void;
  /** Called when the focused pane changes, for the header's current-section mark. */
  onActive(view: ViewId | null): void;
}

export interface DockController {
  api: DockviewApi;
  /** Open (if closed) and focus the panes for a section. */
  open(view: ViewId): void;
  /** Open and focus one pane. */
  openPane(id: PaneId): void;
  /** Throw away the saved arrangement and go back to the default one. */
  reset(): void;
}

const def = (id: PaneId) => PANES.find(p => p.id === id)!;

/**
 * A pane's tab. Dockview's default tab puts a close button inside the tab, and a control nested in
 * another control is announced badly by screen readers (WCAG 4.1.2). Here the × is for the mouse
 * only and hidden from assistive tech; keyboard users close the focused tab with Delete, which the
 * tab announces through aria-keyshortcuts.
 */
function paneTab() {
  const element = document.createElement('div');
  element.className = 'dv-default-tab';
  const label = document.createElement('div');
  label.className = 'dv-default-tab-content';
  const close = document.createElement('div');
  close.className = 'dv-default-tab-action';
  close.setAttribute('aria-hidden', 'true');
  close.title = 'Close (Delete)';
  close.innerHTML = '<svg width="11" height="11" viewBox="0 0 28 28" aria-hidden="true"><path d="M2.1 27.3 0 25.2 11.55 13.65 0 2.1 2.1 0l11.55 11.55L25.2 0l2.1 2.1-11.55 11.55L27.3 25.2l-2.1 2.1-11.55-11.55L2.1 27.3Z" fill="currentColor"/></svg>';
  element.append(label, close);
  return {
    element,
    init(params: { title?: string; api: { close(): void; onDidTitleChange(cb: (e: { title: string }) => void): unknown } }) {
      label.textContent = params.title ?? '';
      params.api.onDidTitleChange(e => { label.textContent = e.title; });
      close.addEventListener('pointerdown', e => e.preventDefault());
      close.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); params.api.close(); });
      queueMicrotask(() => element.closest('.dv-tab')?.setAttribute('aria-keyshortcuts', 'Delete'));
    },
  };
}

export function mountDock(root: HTMLElement, hooks: DockHooks): DockController {
  // Dockview reports a pane as visible while it is still building it (when restoring a layout or
  // moving a pane), before the pane's content is in the page. So collect the changes and tell the
  // app once Dockview has finished, when every visible pane's elements can be found.
  const visible = new Map<PaneId, boolean>();
  const pending = new Set<PaneId>();
  let flushQueued = false;
  const flush = () => {
    flushQueued = false;
    for (const id of pending) { const view = def(id).view; if (view) hooks.onVisible(view, visible.get(id) ?? false); }
    pending.clear();
  };
  const setVisible = (id: PaneId, on: boolean) => {
    if (visible.get(id) === on) return;
    visible.set(id, on);
    pending.add(id);
    if (!flushQueued) { flushQueued = true; queueMicrotask(flush); }
  };

  const api = createDockview(root, {
    theme: { ...themeAbyss, className: 'dockview-theme-abyss astro-dock' },
    disableFloatingGroups: true,          // panes stay in the grid; no floating or pop-out windows
    getTabContextMenuItems: () => ['close', 'closeOthers', 'separator', 'maximize'],
    defaultTabComponent: 'pane-tab',    // every tab uses paneTab() below
    createTabComponent: () => paneTab(),
    createComponent: ({ name }) => {
      const host = document.createElement('div');
      host.className = 'pane-host';
      host.dataset.pane = name;
      const el = hooks.elements[name as PaneId];
      return {
        element: host,
        init: () => { if (el) host.appendChild(el); },
        dispose: () => { if (el && el.parentElement === host) hooks.parking.appendChild(el); },
      };
    },
  });

  const watch = (panel: IDockviewPanel) => {
    const id = panel.id;
    if (!isPaneId(id)) return;
    setVisible(id, panel.api.isVisible);
    panel.api.onDidVisibilityChange(e => setVisible(id, e.isVisible));
  };
  api.onDidAddPanel(watch);
  // Delete on a focused tab closes that pane (see paneTab).
  root.addEventListener('keydown', e => {
    const tab = (e.target as HTMLElement).closest?.('.dv-tab[data-tab-panel-id]');
    if (e.key !== 'Delete' || !tab) return;
    e.preventDefault();
    api.getPanel(tab.getAttribute('data-tab-panel-id') ?? '')?.api.close();
    // Keep keyboard focus in the panes: move it to the tab that is now in front.
    root.querySelector<HTMLElement>('.dv-groupview.dv-active-group .dv-tab.dv-active-tab, .dv-tab.dv-active-tab')?.focus();
  });
  api.onDidRemovePanel(p => { if (isPaneId(p.id)) setVisible(p.id, false); });
  api.onDidActivePanelChange(({ panel }) => {
    hooks.onActive(panel && isPaneId(panel.id) ? def(panel.id).view ?? 'notes' : null);
  });

  const add = (id: PaneId, position?: { referencePanel: string; direction: 'left' | 'right' | 'above' | 'below' | 'within' }, extra: { initialWidth?: number; inactive?: boolean } = {}) =>
    api.addPanel({ id, component: id, title: def(id).title, minimumWidth: def(id).minWidth, ...(position ? { position } : {}), ...extra });

  const buildDefault = () => {
    api.clear();
    for (const s of defaultLayout(root.clientWidth || innerWidth)) {
      add(s.id, s.ref ? { referencePanel: s.ref, direction: s.direction ?? 'right' } : undefined, { initialWidth: s.width, inactive: s.inactive });
    }
    api.getPanel('note')?.api.setActive();
  };

  // Restore the saved arrangement if it is valid, otherwise start from the default one.
  const saved = sanitizeLayout(store.get(LAYOUT_KEY, null));
  let restored = false;
  if (saved) {
    try { api.fromJSON(saved as unknown as Parameters<DockviewApi['fromJSON']>[0]); restored = api.panels.length > 0; } catch { restored = false; }
  }
  if (!restored) { store.del(LAYOUT_KEY); buildDefault(); }
  api.panels.forEach(watch);

  // Save after every change, at most twice a second.
  let saveTimer = 0;
  api.onDidLayoutChange(() => {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { try { store.set(LAYOUT_KEY, api.toJSON()); } catch { /* storage full or off: layout just isn't remembered */ } }, 400);
  });

  const openPane = (id: PaneId) => {
    let panel = api.getPanel(id);
    if (!panel) {
      // Reopen next to where it usually lives: Files to the left of the note, the rest beside the note.
      const anchor = api.getPanel('note') ?? api.panels[0];
      if (!anchor) { add(id); }
      else if (id === 'files') add(id, { referencePanel: anchor.id, direction: 'left' }, { initialWidth: 300 });
      else if (id === 'note') add(id, { referencePanel: anchor.id, direction: 'right' });
      else if (id === 'graph') add(id, { referencePanel: anchor.id, direction: 'within' });
      else {
        const sibling = (['orbits', 'live', 'sky', 'asteroids'] as const).filter(x => x !== id).map(x => api.getPanel(x)).find(Boolean);
        if (sibling) add(id, { referencePanel: sibling.id, direction: 'within' });
        else add(id, { referencePanel: anchor.id, direction: 'right' }, { initialWidth: astroWidth(root.clientWidth) });
      }
      panel = api.getPanel(id);
    }
    panel?.api.setActive();
  };

  return {
    api,
    openPane,
    open(view) { const ids = PANES_FOR_VIEW[view]; ids.forEach(openPane); openPane(ids[ids.length - 1]); },
    reset() { store.del(LAYOUT_KEY); buildDefault(); },
  };
}
