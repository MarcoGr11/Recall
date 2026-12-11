import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  test: {
    root,
    setupFiles: ['tests/setup.js'],
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.js'] } },
      { extends: true, test: { name: 'contract', include: ['tests/contract/**/*.test.js'] } },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.js'],
          fileParallelism: false, // спільна БД, очищення між тестами
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      // Замір продуктивності — лише вручну: npm run perf.
      ...(process.env.PERF
        ? [{ extends: true, test: { name: 'perf', include: ['tests/perf/**/*.perf.js'] } }]
        : []),
    ],
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.js'],
      reporter: ['text', 'lcov'],
    },
  },
});
