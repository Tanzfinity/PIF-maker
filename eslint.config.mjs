import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Storage immutability (docs/reviews/milestone-1-technical-review.md §2). An upload with
// `upsert: true` would overwrite an existing object; it is banned everywhere in application code.
// Tests are exempt only so they can prove the database guard (D20) rejects it.
const noUpsert = {
  selector: "Property[key.name='upsert'][value.value=true]",
  message: 'Storage objects are never overwritten: `upsert: true` is not allowed (originals are immutable).',
};
// Only lib/storage may talk to Supabase Storage.
const storageOnlyInLib = {
  selector: "MemberExpression[property.name='storage'][object.type!='ThisExpression']",
  message: 'Only lib/storage may access Supabase Storage. Use its functions instead.',
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ['**/*.{ts,tsx,mts,js,mjs}'],
    ignores: ['tests/**'],
    rules: { 'no-restricted-syntax': ['error', noUpsert, storageOnlyInLib] },
  },
  {
    files: ['lib/storage/**'],
    rules: { 'no-restricted-syntax': ['error', noUpsert] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
]);

export default eslintConfig;
