import './styles.css';
import { appLayout } from './app.js';
import { DOCK_MIN_WIDTH } from './lib/layout-state';
import { initTheme } from './lib/theme';

initTheme();

// Wide screens: load the pane layout (Dockview) on demand. Phones and narrow windows never
// download it and keep the one-section-at-a-time layout. If loading fails, that layout stays.
const html = document.documentElement;
if (matchMedia(`(min-width: ${DOCK_MIN_WIDTH}px)`).matches) {
  import('./layout/dock')
    .then(({ mountDock }) => {
      const root = document.createElement('div');
      root.id = 'dock';
      document.querySelector('header.top')!.after(root);
      html.classList.add('dock');
      appLayout.prepareDock();
      appLayout.attachDock(mountDock(root, {
        elements: appLayout.elements(),
        parking: appLayout.parking(),
        onVisible: appLayout.setShown,
        onActive: appLayout.markCurrent,
      }));
    })
    .catch(err => {
      console.warn('Pane layout unavailable, using single view:', err);
      html.classList.remove('dock');
      appLayout.fallback();
      document.getElementById('dock')?.remove();
    })
    .finally(() => html.classList.remove('dock-pending'));
}
