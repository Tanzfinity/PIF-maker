import { defineConfig } from 'vitest/config';
import path from 'node:path';

const alias = {
  '@': path.resolve(import.meta.dirname, '.'),
  // Server modules import 'server-only'; in tests they run in Node directly.
  'server-only': path.resolve(import.meta.dirname, 'tests/support/server-only.ts'),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'db',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          // The test clock (app.clock_override) is global, so database files run one at a time.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      // Model evaluation (D26): only when asked for explicitly, never in `npm test` or CI.
      ...(process.env.AI_EVAL
        ? [
            {
              resolve: { alias },
              test: { name: 'eval', include: ['tests/eval/**/*.test.ts'], environment: 'node' as const },
            },
          ]
        : []),
      // Stage 4 scale and soak tests (B1, B8, B11, B12): local stack and stripe-mock only; run by
      // hand or by the manual workflow_dispatch workflow, never in `npm test` or the CI workflow.
      ...(process.env.SOAK
        ? [
            {
              resolve: { alias },
              test: {
                name: 'soak',
                include: ['tests/soak/**/*.test.ts'],
                environment: 'node' as const,
                fileParallelism: false,
                testTimeout: 1_800_000,
                hookTimeout: 600_000,
              },
            },
          ]
        : []),
      // Stage 7.1 migration dry run (spec §10, R1–R5): local stack only, synthetic data only, each
      // scenario in its own throwaway database cloned from m7_base (scripts/m7-template.sh).
      ...(process.env.M7_MIGRATION
        ? [
            {
              resolve: { alias },
              test: {
                name: 'migration',
                include: ['tests/migration/**/*.test.ts'],
                environment: 'node' as const,
                fileParallelism: false,
                testTimeout: 1_800_000,
                hookTimeout: 600_000,
              },
            },
          ]
        : []),
      // Stripe test-mode run (Milestone 4): needs a test key and network access; never in CI.
      ...(process.env.STRIPE_TEST_MODE_RUN
        ? [
            {
              resolve: { alias },
              test: {
                name: 'stripe',
                include: ['tests/stripe-test-mode/**/*.test.ts'],
                environment: 'node' as const,
                fileParallelism: false,
                testTimeout: 900_000,
                hookTimeout: 120_000,
              },
            },
          ]
        : []),
    ],
  },
});
