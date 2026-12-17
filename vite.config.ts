import { defineConfig } from 'vitest/config';

// base './' keeps every URL relative, so the same build works at
// https://<user>.github.io/astronotes/ and at http://localhost:8000/
export default defineConfig({
  base: './',
  build: { outDir: 'dist', target: 'es2022', sourcemap: true },
  test: { include: ['src/**/*.test.ts', 'worker/src/**/*.test.ts'], environment: 'node' }
});
