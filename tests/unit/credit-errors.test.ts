import { describe, expect, it } from 'vitest';
import { CREDIT_ERROR_CODES, CREDIT_ERROR_MESSAGES, creditErrorText, toCreditError } from '@/lib/credits/errors';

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

describe('while the product plans are on (migration 4020)', () => {
  it('no refusal of a generation in the plan speaks of credits, and every other text stays as it is', () => {
    for (const code of [
      'NOT_ELIGIBLE',
      'ORGANISATION_DELETED',
      'RECORD_ARCHIVED',
      'GENERATION_IN_PROGRESS',
      'ATTEMPT_LIMIT',
      'UNSUPPORTED_TEXT',
      'CLASSIFICATION_CHANGED',
      'INVALID_DOCUMENTS',
      'REQUEST_KEY_REUSED',
      'OUTCOME_UNKNOWN',
      'RATE_LIMITED',
      'GENERATION_UNAVAILABLE',
      'FREE_PIFS_USED',
      'PLACES_FULL',
      'PRODUCT_ARCHIVED',
      'SCENT_NEEDS_FORMULA',
      'SCENT_DIFFERENT',
      'FORBIDDEN',
      'NOT_FOUND',
    ] as const)
      expect(creditErrorText(code, true), code).not.toMatch(/credit/i);
    for (const code of CREDIT_ERROR_CODES) expect(creditErrorText(code, false)).toBe(CREDIT_ERROR_MESSAGES[code]);
  });
});

describe('unavailable versus failed generation', () => {
  it('are distinct codes with distinct wording, and both say the customer is not charged', () => {
    expect(toCreditError('GENERATION_UNAVAILABLE: final PDF generation is not available yet').code).toBe(
      'GENERATION_UNAVAILABLE',
    );
    expect(CREDIT_ERROR_MESSAGES.GENERATION_UNAVAILABLE).toMatch(/not available yet/);
    expect(CREDIT_ERROR_MESSAGES.GENERATION_UNAVAILABLE).toMatch(/not been charged/);
    expect(CREDIT_ERROR_MESSAGES.GENERATION_FAILED).toMatch(/technical problem/);
    expect(CREDIT_ERROR_MESSAGES.GENERATION_FAILED).toMatch(/credit has been returned/);
    expect(CREDIT_ERROR_MESSAGES.GENERATION_UNAVAILABLE).not.toBe(CREDIT_ERROR_MESSAGES.GENERATION_FAILED);
  });
});

describe('Stage 7.1 lot trigger errors (Revision 3 §4.5.4, §8.6 item 7)', () => {
  it('LOT_DRIFT and the other lot errors reach the customer only as the generic UNEXPECTED text', () => {
    for (const message of [
      'LOT_DRIFT: purchased credit lot does not match the credit balance',
      'LOT_MISSING: allowance 00000000-0000-0000-0000-000000000000 has no credit lot',
      'LOT_OWNERSHIP_MISMATCH: lot does not belong to this row',
      'LOT_UNMAPPED_TYPE: purchased ledger row x has type subscription_expiry',
    ]) {
      expect(toCreditError(message).code).toBe('UNEXPECTED');
    }
    expect(CREDIT_ERROR_MESSAGES.UNEXPECTED).toBe('Something went wrong. Please try again.');
  });
});
