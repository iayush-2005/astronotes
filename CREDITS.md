# Credits and third-party licences

AstroNotes is MIT-licensed. It uses these open-source projects; every one is under a permissive licence,
checked automatically by `npm run licenses` on every pull request.

| Project | Used for | Licence | How it is included |
| --- | --- | --- | --- |
| [Dockview](https://dockview.dev) 8.11.1 (`dockview-core`, plus the stylesheet from `dockview`) | Tabs and split panes on wide screens | MIT | npm, bundled by Vite into a file only wide screens download |
| [KaTeX](https://katex.org) 0.19.1 | Math rendering | MIT | jsDelivr CDN, pinned with SRI hashes |
| [IBM Plex Sans / Mono](https://github.com/IBM/plex), [Sora](https://github.com/sora-xor/sora-font) | Fonts | SIL Open Font License 1.1 | Google Fonts |
| [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen) | Rust ↔ JavaScript bridge | MIT / Apache-2.0 | Rust crate, compiled into pkg/ |
| JPL "Keplerian Elements for Approximate Positions of the Major Planets" | Orbital elements | Public domain (NASA/JPL) | Numbers in engine/src/lib.rs and src/lib/engine.ts |
| [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org), [Vitest](https://vitest.dev) | Build and test tools (not shipped) | MIT / Apache-2.0 | npm devDependencies |

Rule: code from copyleft projects (GPL, AGPL, such as Logseq or Joplin) is never copied in.
Reading them to learn is fine; libraries are added only through npm so their licences stay checked.
