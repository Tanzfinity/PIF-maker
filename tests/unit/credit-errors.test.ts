import { describe, expect, it } from 'vitest';
import { CREDIT_ERROR_MESSAGES, toCreditError } from '@/lib/credits/errors';

describe('credit error mapping', () => {
  it('maps database error prefixes to stable codes', () => {
    expect(toCreditError('INSUFFICIENT_CREDITS: no subscription or purchased credit available').code).toBe(
      'INSUFFICIENT_CREDITS',
    );
    expect(toCreditError('CLASSIFICATION_CHANGED: the record changed').code).toBe('CLASSIFICATION_CHANGED');
    expect(toCreditError('something else').code).toBe('UNEXPECTED');
  });

  it('customer messages never claim safety, compliance or approval', () => {
    for (const m of Object.values(CREDIT_ERROR_MESSAGES)) {
      expect(m).not.toMatch(/\b(safe|compliant|approved|certified)\b/i);
    }
  });
});
