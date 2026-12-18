/**
 * Stage 7.4b Option O-1, O-T6 differential replay (spec revision 6, §13). Run only by
 * tests/migration/o1-differential.test.ts, once per side, against a throwaway twin database:
 *   R: migrations up to 3850, `lib/payments/webhook.ts` replaced for every importer by
 *      tests/o1diff/webhook-r.ts (the 3850 reference invoice path);
 *   N: migrations up to 3860, production code.
 * Only imports from test code are redirected on R; an application module that imports webhook.ts
 * itself (lib/payments/jobs.ts, plan-change-jobs.ts) keeps the production module, so a
 * reconciliation run through the job runner would fail on R and show as a difference.
 * The setup file seeds Stripe ids and writes a canonical snapshot per test. Files run one at a time
 * in the order of O1_DIFF_FILES on both sides (never vitest's duration cache, which differs
 * between the two runs): a test may read global state that earlier files left (platform admins).
 */
import { defineConfig, type Plugin } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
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

const FILES = (process.env.O1_DIFF_FILES ?? '').split(',').filter(Boolean);

/** The same file order on R and N: the order of O1_DIFF_FILES. */
class ListedOrder extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    const at = (f: TestSpecification) => FILES.indexOf(path.relative(root, f.moduleId));
    if (files.some((f) => at(f) < 0)) throw new Error('a test file is not in O1_DIFF_FILES');
    return [...files].sort((a, b) => at(a) - at(b));
  }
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
    include: FILES,
    sequence: { sequencer: ListedOrder },
    environment: 'node',
    fileParallelism: false,
    setupFiles: process.env.O1_DIFF_NOSETUP ? [] : ['tests/o1diff/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
