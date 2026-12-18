/**
 * Stage 7.4b Option O-1, O-T6 differential replay (spec revision 6, §13). Run only by
 * tests/migration/o1-differential.test.ts, once per side, against a throwaway twin database:
 *   R: migrations up to 3850, `lib/payments/webhook.ts` replaced for every importer by
 *      tests/o1diff/webhook-r.ts (the 3850 reference invoice path);
 *   N: migrations up to 3860, production code.
 * Only imports from test code are redirected on R; an application module that imports webhook.ts
 * itself (lib/payments/jobs.ts, plan-change-jobs.ts) keeps the production module, so a
 * reconciliation run through the job runner would fail on R and show as a difference.
 * The setup file seeds Stripe ids, fixes the clocks and writes a canonical snapshot per test.
 */
import { defineConfig, type Plugin } from 'vitest/config';
import path from 'node:path';

const root = import.meta.dirname;
const WEBHOOK = path.resolve(root, 'lib/payments/webhook.ts');
const R_MODULE = path.resolve(root, 'tests/o1diff/webhook-r.ts');
const REFERENCE = path.resolve(root, 'tests/support/reference/invoice-path-3850.ts');

function referenceSide(): Plugin {
  return {
    name: 'o1-diff-reference-side',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      // Test code only: application modules keep their own imports (no cycle through webhook.ts).
      if (!importer || importer === R_MODULE || importer === REFERENCE) return null;
      if (!importer.startsWith(path.join(root, 'tests') + path.sep)) return null;
      if (!/webhook(\.ts)?$/.test(source)) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      return r && r.id === WEBHOOK ? R_MODULE : null;
    },
  };
}

const side = process.env.O1_DIFF_SIDE;
if (side !== 'R' && side !== 'N') throw new Error('O1_DIFF_SIDE must be R or N');

export default defineConfig({
  plugins: side === 'R' ? [referenceSide()] : [],
  resolve: {
    alias: {
      '@': root,
      'server-only': path.resolve(root, 'tests/support/server-only.ts'),
    },
  },
  test: {
    include: (process.env.O1_DIFF_FILES ?? '').split(',').filter(Boolean),
    environment: 'node',
    fileParallelism: false,
    setupFiles: process.env.O1_DIFF_NOSETUP ? [] : ['tests/o1diff/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
