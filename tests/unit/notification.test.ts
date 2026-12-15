/**
 * Market-specific notification references (owner review of Milestone 5, item A): assessment,
 * labels, completeness wording and the PIF template, for all three markets.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { renderPifHtml } from '@/lib/pdf/template';
import { evaluate, type CompletenessInput } from '@/lib/regulatory/completeness/v1';
import {
  assessNotification,
  mentionedSystems,
  NOTIFICATION_SYSTEM,
  notificationCheck,
  notificationLabel,
  notificationNote,
} from '@/lib/regulatory/notification';
import { findStatusAssertions } from '@/lib/regulatory/status';
import { sampleMeta, sampleSnapshot } from '@/tests/fixtures/pif/sample';

const MARKETS = ['GB', 'NI', 'EU'] as const;
const text = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<wbr>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ');

describe('notification system per market', () => {
  it('maps Great Britain to SCPN and Northern Ireland and the EU to CPNP', () => {
    expect(NOTIFICATION_SYSTEM).toEqual({ GB: 'SCPN', NI: 'CPNP', EU: 'CPNP' });
  });

  it('finds a system named as a whole word only, in any case', () => {
    expect(mentionedSystems('SCPN-FICTIONAL-1')).toEqual(['SCPN']);
    expect(mentionedSystems('cpnp 1234567')).toEqual(['CPNP']);
    expect(mentionedSystems('ref (SCPN)')).toEqual(['SCPN']);
    expect(mentionedSystems('XSCPNX 12')).toEqual([]);
    expect(mentionedSystems('1234567')).toEqual([]);
    expect(mentionedSystems(null)).toEqual([]);
  });

  it.each(MARKETS)('classifies references for %s', (market) => {
    const exp = NOTIFICATION_SYSTEM[market];
    const other = exp === 'SCPN' ? 'CPNP' : 'SCPN';
    expect(assessNotification(market, '', null).status).toBe('none');
    expect(assessNotification(market, '  ', exp).status).toBe('none');
    expect(assessNotification(market, '1234567', exp)).toEqual({
      status: 'confirmed',
      expected: exp,
      reference: '1234567',
      system: exp,
    });
    // Entered before the rule, or not yet confirmed: never assumed to be either system.
    expect(assessNotification(market, '1234567', null)).toMatchObject({ status: 'unconfirmed', system: null });
    expect(assessNotification(market, `${exp}-1`, null)).toMatchObject({ status: 'unconfirmed', system: null });
    // Naming or confirming the other system is a conflict, even when confirmed.
    expect(assessNotification(market, `${other}-1`, exp)).toMatchObject({ status: 'conflict', system: null });
    expect(assessNotification(market, '1234567', other)).toMatchObject({ status: 'conflict', system: null });
    // The reference is kept exactly as typed (trimmed only).
    expect(assessNotification(market, ' AB-12 ', exp).reference).toBe('AB-12');
  });

  it.each(MARKETS)('never labels a reference with the other system (%s)', (market) => {
    const other = NOTIFICATION_SYSTEM[market] === 'SCPN' ? 'CPNP' : 'SCPN';
    for (const [ref, sys] of [
      ['1', NOTIFICATION_SYSTEM[market]],
      ['1', null],
      [`${other}-1`, null],
      ['', null],
    ] as const) {
      const a = assessNotification(market, ref, sys);
      expect(notificationLabel(a)).not.toContain(other);
      const note = notificationNote(market, a);
      expect(findStatusAssertions(note), note).toEqual([]);
      expect(note).not.toMatch(/PIF Studio (has )?(submitted|notified|verified)/i);
    }
    expect(notificationLabel(assessNotification(market, '1', NOTIFICATION_SYSTEM[market]))).toBe(
      `${NOTIFICATION_SYSTEM[market]} notification reference`,
    );
  });
});

describe('BUSINESS.NOTIFICATION completeness check', () => {
  const rule = {
    code: 'BUSINESS.NOTIFICATION',
    section: 'business',
    severity: 'info' as const,
    rule_type: 'custom' as const,
    params: { check: 'notification_reference_market' },
    guidance_md: null,
  };
  const input = (market: (typeof MARKETS)[number], s2: Record<string, string>): CompletenessInput => ({
    sections: { 2: s2 },
    responsiblePerson: null,
    formulation: null,
    documents: [],
    cpsrStatus: 'missing',
    rules: [rule],
    market,
  });
  const result = (market: (typeof MARKETS)[number], s2: Record<string, string>) =>
    evaluate(input(market, s2)).results[0];

  it.each(MARKETS)('passes only a confirmed reference and flags the rest (%s)', (market) => {
    const exp = NOTIFICATION_SYSTEM[market];
    expect(result(market, { notification_reference: '1', notification_system: exp }).outcome).toBe('pass');
    expect(result(market, {}).message).toBe(`Record the ${exp} notification reference when you have one.`);
    expect(result(market, { notification_reference: '1' }).message).toMatch(/^Confirm that the notification reference/);
    expect(result(market, { notification_reference: '1' }).message).toContain(exp);
    const other = exp === 'SCPN' ? 'CPNP' : 'SCPN';
    expect(result(market, { notification_reference: `${other} 1` }).message).toMatch(/does not match/);
    // Non-blocking: never affects "documentation supplied".
    expect(evaluate(input(market, {})).blockingMissing).toEqual([]);
    expect(notificationCheck(market, assessNotification(market, '1', exp)).pass).toBe(true);
  });

  it('cannot run without the market, and then never passes', () => {
    const r = evaluate({
      ...input('GB', { notification_reference: '1', notification_system: 'SCPN' }),
      market: undefined,
    });
    expect(r.results[0].outcome).toBe('fail');
  });
});

describe('PIF template', () => {
  it.each(MARKETS)('prints the %s reference under its own system only', (market) => {
    const t = text(renderPifHtml(sampleSnapshot({ market }), sampleMeta()));
    const exp = NOTIFICATION_SYSTEM[market];
    const other = exp === 'SCPN' ? 'CPNP' : 'SCPN';
    expect(t).toContain(`${exp} notification reference ${sampleSnapshot({ market }).notificationReference}`);
    expect(t).not.toContain(other);
    expect(t).toContain('PIF Studio does not submit or check notifications.');
  });

  it('shows an unconfirmed or conflicting reference neutrally, as entered', () => {
    const base = sampleSnapshot({ market: 'EU' });
    const un = text(renderPifHtml({ ...base, notification: assessNotification('EU', '1234567', null) }, sampleMeta()));
    expect(un).toContain('Notification reference (not confirmed for this market) 1234567');
    expect(un).not.toContain('CPNP notification reference');
    const bad = text(
      renderPifHtml({ ...base, notification: assessNotification('EU', 'SCPN-OLD-9', null) }, sampleMeta()),
    );
    expect(bad).toContain('Notification reference (does not match this market) SCPN-OLD-9');
    expect(bad).not.toContain('SCPN notification reference');
    expect(bad).not.toContain('CPNP notification reference SCPN');
  });

  it('keeps the original, generic presentation for snapshots taken before the change', () => {
    const { notification: _omit, ...old } = sampleSnapshot({ market: 'NI' });
    void _omit;
    const t = text(renderPifHtml({ ...old, notificationReference: 'OLD-REF-1' }, sampleMeta()));
    expect(t).toContain('Notification reference OLD-REF-1');
    expect(t).not.toMatch(/(SCPN|CPNP) notification reference/);
  });

  it('shows the market system with "Not provided" when no reference is recorded', () => {
    const base = sampleSnapshot({ market: 'NI' });
    const t = text(
      renderPifHtml(
        { ...base, notificationReference: null, notification: assessNotification('NI', null, null) },
        sampleMeta(),
      ),
    );
    expect(t).toContain('CPNP notification reference Not provided');
  });
});
