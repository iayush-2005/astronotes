# Changelog

## 2.0.0 (2026-12-23)

The v2 rebuild, from a single-page notebook into an Obsidian-style notes app with an astronomy side
section. Notes saved by 1.x load unchanged. For readers rather than developers, see
[docs/whats-new-2.0.md](docs/whats-new-2.0.md).

- **M1 Foundation:** Vite 8 + TypeScript (strict) and typed modules with Vitest tests. An npm licence check in CI.
- **M2 Layout:** tabs and split panes on wide screens with Dockview 8.11.1 (MIT), loaded only at 900 px or wider. The layout is saved and checked on load.
- **M3 Editor:** CodeMirror 6 with our own live preview. Suggestions for `[[` and `#`, shortcuts, and a plain text-box fallback.
- **M4 Navigation:** a palette on a native `<dialog>` (ARIA combobox) with a quick switcher, commands and full-text search (words, "phrases", #tags).
- **M5 Graph:** our own force layout on a canvas, with a text list of the same links.
- **M6 Notes folder:** notes as `.md` files in a real folder through the File System Access API. Covers edits either side, renames, conflicts, `.trash` with Undo, a single tab syncing at a time, and `.zip` export.
- **M7 NASA:** Sky today (APOD) and Asteroids (NeoWs) panes. A Cloudflare Worker holds the key, answers only this site and caches answers. Retries and clearer errors were added in M8.
- **M8 Redesign:** an original "workbench" theme with light, dark and system modes. A sidebar, a notes-first default layout, and single-key shortcuts.
- **M9 Managing notes:** nested folders, carried through Drive sync, the notes folder (as subfolders), backups, `.zip` and folder import. Also pins, sorting, daily notes, templates (`{{date}}` and similar) and unlinked mentions.
- **M10 Auto-sort:** an Inbox and on-device TF-IDF folder and tag suggestions with reasons. A note is filed automatically only when one folder clearly wins, with Undo.
- **M11 AI search:** all-MiniLM-L6-v2 through transformers.js on ONNX Runtime Web, in a Web Worker. It is off until turned on, and the engine is served by this site. Vectors live in IndexedDB and are updated per passage. The palette gets a "By meaning" group and notes get "Related by meaning". `make ai-check` tests the real model, and a stand-in model runs in the browser tests.
- **M12 Release:** version 2.0.0, release notes and `make release`. The licence check now reads the build's source maps.

Tests at release: 190 browser checks (axe WCAG 2.2 AA in both themes), 148 TypeScript tests, 14 sync tests, 5 Rust tests and the Rust ↔ TypeScript parity fixture.
