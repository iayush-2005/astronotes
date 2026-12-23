import { defineConfig } from 'vitest/config';
// `make ai-check`: the AI search with the real model (downloads ~23 MB from Hugging Face once, into .ai-cache/).
export default defineConfig({ test: { include: ['qa/ai_check.ts'], environment: 'node', testTimeout: 300_000 } });
