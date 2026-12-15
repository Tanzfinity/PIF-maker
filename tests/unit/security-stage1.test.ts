import { afterEach, describe, expect, it } from 'vitest';
import { isOtpType, safeNext } from '@/lib/auth/redirect';
import { cspHeader, newNonce } from '@/lib/security/csp';
import { parseCspReports } from '@/lib/security/csp-report';
import { captchaOptions, captchaProvider } from '@/lib/security/captcha';

describe('post-authentication redirects', () => {
  it('allow only fixed relative destinations', () => {
    expect(safeNext('/dashboard')).toBe('/dashboard');
    expect(safeNext('/dashboard/products?x=1')).toBe('/dashboard/products');
    expect(safeNext('/reset-password')).toBe('/reset-password');
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
      '/admin',
      '/dashboardx',
      '',
      null,
    ]) {
      expect(safeNext(bad)).toBe('/dashboard');
    }
  });
  it('accept only known link types', () => {
    expect(isOtpType('recovery')).toBe(true);
    expect(isOtpType('magiclink')).toBe(false);
    expect(isOtpType(null)).toBe(false);
  });
});

describe('content security policy', () => {
  it('uses a fresh 128-bit nonce with strict-dynamic and no eval outside development', () => {
    const a = newNonce();
    expect(Buffer.from(a, 'base64')).toHaveLength(16);
    expect(newNonce()).not.toBe(a);
    const p = cspHeader(a);
    expect(p).toContain(`script-src 'self' 'nonce-${a}' 'strict-dynamic'`);
    expect(p).not.toContain('unsafe-eval');
    expect(p).toContain("object-src 'none'");
    expect(p).toContain("frame-ancestors 'none'");
    expect(p).toContain('report-uri /api/csp-report');
    expect(cspHeader(a, true)).toContain("'unsafe-eval'");
  });
  it('reduces reports to a few fields without query strings', () => {
    expect(
      parseCspReports({
        'csp-report': {
          'document-uri': 'http://localhost:3000/dashboard/pifs/x?token=secret',
          'effective-directive': 'script-src-elem',
          'blocked-uri': 'https://cdn.example/a.js?k=v',
        },
      }),
    ).toEqual([
      {
        directive: 'script-src-elem',
        blocked: 'https://cdn.example/a.js',
        document: 'http://localhost:3000/dashboard/pifs/x',
        disposition: 'report',
      },
    ]);
    expect(parseCspReports([{ type: 'deprecation', body: {} }])).toEqual([]);
    expect(parseCspReports('nonsense')).toEqual([]);
    expect(parseCspReports(Array.from({ length: 50 }, () => ({ type: 'csp-violation', body: {} })))).toHaveLength(20);
  });
});

describe('CAPTCHA hook', () => {
  afterEach(() => {
    delete process.env.CAPTCHA_PROVIDER;
  });
  it('is off by default and then sends nothing', () => {
    const form = new FormData();
    form.set('captcha_token', 'abc');
    expect(captchaProvider()).toBe('off');
    expect(captchaOptions(form)).toEqual({});
  });
  it('passes the token to Supabase Auth only once a provider is configured', () => {
    process.env.CAPTCHA_PROVIDER = 'turnstile';
    const form = new FormData();
    form.set('captcha_token', 'abc');
    expect(captchaOptions(form)).toEqual({ captchaToken: 'abc' });
    process.env.CAPTCHA_PROVIDER = 'something-else';
    expect(captchaProvider()).toBe('off');
  });
});
