# Credits and third-party licences

AstroNotes is MIT-licensed. It uses these open-source projects; every one is under a permissive licence,
checked automatically by `npm run licenses` on every pull request (it reads the build's source maps, so it checks exactly what visitors download; `sharp`, an image library transformers.js lists for Node.js, is installed but never part of the site).

| Project | Used for | Licence | How it is included |
| --- | --- | --- | --- |
| [Dockview](https://dockview.dev) 8.11.1 (`dockview-core`, plus the stylesheet from `dockview`) | Tabs and split panes on wide screens | MIT | npm, bundled by Vite into a file only wide screens download |
| [CodeMirror 6](https://codemirror.net) (`@codemirror/*`, `@lezer/*`) | The note editor: Markdown parsing, suggestions, undo, list handling | MIT | npm, bundled by Vite into a file fetched when a note is edited |
| [KaTeX](https://katex.org) 0.19.1 | Math rendering | MIT | jsDelivr CDN, pinned with SRI hashes |
| [transformers.js](https://github.com/huggingface/transformers.js) 4.3.2 (`@huggingface/transformers`, with `@huggingface/jinja` MIT and `@huggingface/tokenizers` inside) | AI search: runs the sentence model in a Web Worker | Apache-2.0 | npm, bundled by Vite into the AI worker, loaded only when AI search is on |
| [ONNX Runtime Web](https://onnxruntime.ai) (`onnxruntime-web`) | The engine that runs the model (WebAssembly) | MIT | npm; the engine file is copied into `ort/` and served by this site |
| [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) ([ONNX version by Xenova](https://huggingface.co/Xenova/all-MiniLM-L6-v2)) | The sentence model: turns passages into vectors | Apache-2.0 | Downloaded from Hugging Face by the browser when AI search is turned on; not in the repository |
| [IBM Plex Serif / Sans / Mono](https://github.com/IBM/plex) | Fonts | SIL Open Font License 1.1 | Google Fonts |
| [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen) | Rust ↔ JavaScript bridge | MIT / Apache-2.0 | Rust crate, compiled into pkg/ |
| JPL "Keplerian Elements for Approximate Positions of the Major Planets" | Orbital elements | Public domain (NASA/JPL) | Numbers in engine/src/lib.rs and src/lib/engine.ts |
| NASA APIs: [APOD](https://api.nasa.gov) and [NeoWs](https://api.nasa.gov) (JPL close-approach data) | Sky today and Asteroids panes | US government data, public domain; individual APOD images may carry the photographer's copyright, which the pane shows | Fetched at run time, through the Worker or with NASA's demo key |
| [Wrangler](https://developers.cloudflare.com/workers/wrangler/) | Building and deploying the NASA Worker (not shipped to the site) | MIT / Apache-2.0 | npm, in `worker/` only |
| [Vite](https://vite.dev), [TypeScript](https://www.typescriptlang.org), [Vitest](https://vitest.dev) | Build and test tools (not shipped) | MIT / Apache-2.0 | npm devDependencies |

The live-preview layer (`src/editor/live-preview.ts`) is our own, built on CodeMirror's syntax tree; `codemirror-markdown-hybrid` was considered and not used (it ships Mermaid, a second KaTeX and five language packs, 24 MB).

Rule: code from copyleft projects (GPL, AGPL, such as Logseq or Joplin) is never copied in.
Reading them to learn is fine; libraries are added only through npm so their licences stay checked.
