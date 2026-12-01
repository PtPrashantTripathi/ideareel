import { defineConfig } from 'vitest/config';

// Three tiers (docs/ARCHITECTURE.md):
//   unit   - no browser, no network, no API. Target < 60 s. Run by `pnpm test` and `pnpm verify`.
//   render - needs Chrome, serial, minutes. Run by `pnpm test:render`.
//   live   - spends money / needs keys. Only with IDEAREEL_LIVE=1. Never part of `pnpm verify`.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/*/test/**/*.test.ts', 'tools/**/*.test.ts'],
          exclude: ['packages/*/test/render/**', 'packages/*/test/live/**', 'tools/**/*.render.test.ts', '**/node_modules/**'],
        },
      },
      {
        test: {
          name: 'render',
          environment: 'node',
          include: ['packages/*/test/render/**/*.test.ts', 'tools/**/*.render.test.ts'],
          fileParallelism: false,
          testTimeout: 600_000,
          hookTimeout: 600_000,
        },
      },
      {
        test: {
          name: 'live',
          environment: 'node',
          include: ['packages/*/test/live/**/*.test.ts'],
          fileParallelism: false,
          testTimeout: 300_000,
        },
      },
    ],
  },
});
