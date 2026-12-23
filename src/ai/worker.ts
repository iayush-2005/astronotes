/// <reference lib="webworker" />
// AI search worker (v2 milestone 11). Runs the all-MiniLM-L6-v2 sentence model (Apache-2.0) with
// transformers.js (Apache-2.0) on ONNX Runtime Web (MIT), off the page's main thread.
// The model (~23 MB, quantised) comes once from Hugging Face and the browser keeps it; the engine
// is served by this site (public/ort/). Nothing typed into notes leaves the device.
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

export const MODEL = 'Xenova/all-MiniLM-L6-v2';
let extractor: FeatureExtractionPipeline | null = null;

type In = { id: number; type: 'init'; base: string } | { id: number; type: 'embed'; texts: string[] };

self.onmessage = async (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
      if (onnx.wasm) {
        onnx.wasm.wasmPaths = { mjs: m.base + 'ort/ort-wasm-simd-threaded.asyncify.mjs', wasm: m.base + 'ort/ort-wasm-simd-threaded.asyncify.wasm' };
        onnx.wasm.numThreads = 1;                           // GitHub Pages cannot enable shared memory threads
      }
      const seen = new Map<string, [number, number]>();
      extractor = await pipeline('feature-extraction', MODEL, {
        dtype: 'q8', device: 'wasm',
        progress_callback: (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress' || !p.file) return;
          seen.set(p.file, [p.loaded ?? 0, p.total ?? 0]);
          let loaded = 0, total = 0;
          for (const [l, t] of seen.values()) { loaded += l; total += t; }
          (self as unknown as Worker).postMessage({ type: 'progress', loaded, total });
        },
      }) as FeatureExtractionPipeline;
      (self as unknown as Worker).postMessage({ id: m.id, ok: true });
    } else if (m.type === 'embed') {
      if (!extractor) throw new Error('not ready');
      const out = await extractor(m.texts, { pooling: 'mean', normalize: true });
      const data = Float32Array.from(out.data as Float32Array), dim = out.dims[out.dims.length - 1];
      (self as unknown as Worker).postMessage({ id: m.id, ok: true, dim, data }, [data.buffer]);
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, ok: false, error: String((err as Error)?.message ?? err).slice(0, 300) });
  }
};
