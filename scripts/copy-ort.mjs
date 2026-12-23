// Copies the ONNX Runtime engine (Microsoft, MIT) that the AI search uses into public/ort/, so the
// site serves it itself instead of fetching it from a CDN. Runs before `npm run dev` and `npm run build`.
// Only the build that transformers.js loads in browsers is copied (the "asyncify" one).
import { copyFileSync, mkdirSync, existsSync, statSync, readFileSync } from 'node:fs';
const from = 'node_modules/onnxruntime-web/dist/', to = 'public/ort/';
const files = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];
mkdirSync(to, { recursive: true });
for (const f of files) {
  if (!existsSync(from + f)) { console.error(`copy-ort: ${from + f} is missing; run npm ci`); process.exit(1); }
  if (!existsSync(to + f) || statSync(to + f).size !== statSync(from + f).size) copyFileSync(from + f, to + f);
}
const v = JSON.parse(readFileSync('node_modules/onnxruntime-web/package.json', 'utf8')).version;
console.log(`copy-ort: ONNX Runtime Web ${v} engine in ${to}`);
