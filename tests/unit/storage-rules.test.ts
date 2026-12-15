/** The ESLint rules that keep stored originals immutable actually fire (docs/reviews §2). */
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: process.cwd() });
const lint = async (code: string, filePath: string) =>
  (await eslint.lintText(code, { filePath }))[0].messages.filter((m) => m.ruleId === 'no-restricted-syntax');

describe('storage lint rules', () => {
  it('ban upsert: true everywhere in application code, including lib/storage', async () => {
    const code = `export const f = (s: any) => s.from('documents').upload('k', 'b', { upsert: true });\n`;
    expect((await lint(code, 'lib/storage/example.ts')).map((m) => m.message)).toEqual([
      expect.stringMatching(/never overwritten/),
    ]);
    expect((await lint(code, 'app/example.ts')).length).toBeGreaterThan(0);
  });

  it('allow upsert: false', async () => {
    const code = `export const f = (s: any) => s.from('q').createSignedUploadUrl('k', { upsert: false });\n`;
    expect(await lint(code, 'lib/storage/example.ts')).toEqual([]);
  });

  it('forbid Storage access outside lib/storage', async () => {
    const code = `export const f = (db: any) => db.storage.from('documents').remove(['k']);\n`;
    expect((await lint(code, 'app/(dashboard)/example.ts')).map((m) => m.message)).toEqual([
      expect.stringMatching(/Only lib\/storage/),
    ]);
    expect(await lint(code, 'lib/storage/example.ts')).toEqual([]);
  });
});
