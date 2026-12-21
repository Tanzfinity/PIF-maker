import { describe, expect, it } from 'vitest';
import { prototypeImageryEnabled, PROTOTYPE_IMAGES } from '@/components/ui/prototype-image';

describe('prototype reference imagery flag (Batch 2B, default off)', () => {
  it('is on only for the exact value "1"', () => {
    expect(prototypeImageryEnabled('1')).toBe(true);
    for (const v of [undefined, '', '0', 'true', 'yes', ' 1', '1 ', 'on']) {
      expect(prototypeImageryEnabled(v)).toBe(false);
    }
  });

  it('is off in the test environment, where the variable is not set', () => {
    expect(process.env.NEXT_PUBLIC_PROTOTYPE_REFERENCE_IMAGERY).toBeUndefined();
    expect(prototypeImageryEnabled()).toBe(false);
  });

  it('serves only files from the git-ignored prototype folder', () => {
    for (const img of Object.values(PROTOTYPE_IMAGES)) {
      expect(img.src.startsWith('/prototype-reference/')).toBe(true);
    }
  });
});
