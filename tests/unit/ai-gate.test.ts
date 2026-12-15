import { describe, expect, it } from 'vitest';
import { decideAiProcessing, STATELESS_AI_OPTIONS } from '@/lib/ai/gate';

describe('AI privacy gate', () => {
  it('is closed when the platform switch is off, even with consent', () => {
    expect(decideAiProcessing({ platformEnabled: false, consentId: 'c1' })).toEqual({
      allowed: false,
      reason: 'PLATFORM_DISABLED',
    });
  });
  it('is closed without consent or for an AI-excluded document', () => {
    expect(decideAiProcessing({ platformEnabled: true, consentId: null })).toEqual({
      allowed: false,
      reason: 'NO_CONSENT_OR_EXCLUDED',
    });
  });
  it('opens only when both hold, carrying the consent id', () => {
    expect(decideAiProcessing({ platformEnabled: true, consentId: 'c1' })).toEqual({ allowed: true, consentId: 'c1' });
  });
  it('AI calls are stateless', () => {
    expect(STATELESS_AI_OPTIONS).toEqual({ store: false });
  });
});
