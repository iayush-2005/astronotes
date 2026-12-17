// Colour theme: 'light', 'dark' or 'system' (follow the device). The choice is kept in localStorage;
// the inline script in index.html applies it before the first paint, so pages never flash.
export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'astronotes.theme';

export function savedTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem(KEY);
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch { return 'system'; }
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): 'light' | 'dark' {
  return choice === 'system' ? (systemDark ? 'dark' : 'light') : choice;
}

const media = () => matchMedia('(prefers-color-scheme: dark)');

/** Apply a choice: sets html[data-theme], marks the theme buttons, and tells canvases to redraw. */
export function applyTheme(choice: ThemeChoice, save = true): void {
  if (save) { try { choice === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, choice); } catch { /* storage off */ } }
  const theme = resolveTheme(choice, media().matches);
  const root = document.documentElement;
  const changed = root.dataset.theme !== theme;
  root.dataset.theme = theme;
  document.querySelectorAll<HTMLButtonElement>('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === choice)));
  if (changed) document.dispatchEvent(new CustomEvent('astronotes:theme', { detail: theme }));
}

/** Wire the theme buttons and follow the device setting while 'system' is chosen. */
export function initTheme(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-theme-set]').forEach(b =>
    b.addEventListener('click', () => applyTheme(b.dataset.themeSet as ThemeChoice)));
  media().addEventListener('change', () => { if (savedTheme() === 'system') applyTheme('system', false); });
  applyTheme(savedTheme(), false);
}
