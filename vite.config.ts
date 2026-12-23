import { defineConfig } from 'vitest/config';

// ONNX Runtime names its engine file in its code, so Vite would publish a second 26 MB copy in assets/.
// The app loads the engine from ort/ (scripts/copy-ort.mjs, set in src/ai/worker.ts), so drop the copy.
const dropOrtCopy = { name: 'drop-duplicate-ort-engine', generateBundle(_: unknown, bundle: Record<string, unknown>) { for (const k of Object.keys(bundle)) if (/ort-wasm[^/]*\.wasm$/.test(k)) delete bundle[k]; } };

// base './' keeps every URL relative, so the same build works at
// https://<user>.github.io/astronotes/ and at http://localhost:8000/
export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022', sourcemap: true },
  // The AI search worker (src/ai/worker.ts) is an ES module, so transformers.js can load the engine itself.
  worker: { format: 'es', plugins: () => [dropOrtCopy] },
  plugins: [dropOrtCopy],
  test: { include: ['src/**/*.test.ts', 'worker/src/**/*.test.ts'], environment: 'node' }
});
