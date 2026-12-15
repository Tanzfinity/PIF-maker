/**
 * CAPTCHA hook (Milestone 6 Stage 1): prepared, NOT active. No provider is configured or
 * contacted. When the owner approves a provider, set CAPTCHA_PROVIDER and enable the matching
 * captcha setting in Supabase Auth; the token from the form is then passed to Supabase Auth,
 * which verifies it server-side. With the default 'off', nothing is sent anywhere.
 */
import 'server-only';

export type CaptchaProvider = 'off' | 'turnstile' | 'hcaptcha';

export function captchaProvider(): CaptchaProvider {
  const v = process.env.CAPTCHA_PROVIDER;
  return v === 'turnstile' || v === 'hcaptcha' ? v : 'off';
}

/** Options to add to Supabase Auth calls: none while CAPTCHA is off. */
export function captchaOptions(form: FormData): { captchaToken?: string } {
  if (captchaProvider() === 'off') return {};
  const token = form.get('captcha_token');
  return typeof token === 'string' && token ? { captchaToken: token } : {};
}
