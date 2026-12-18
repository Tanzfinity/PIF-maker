/** Stage 7.4b §12: credits page Plan section state (pure helper) and the switch gate on the page. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mayRequest, planSectionState, type PlanRequestRow } from '@/lib/payments/plan-change-view';

const row = (over: Partial<PlanRequestRow>): PlanRequestRow => ({
  id: '00000000-0000-4000-8000-000000000001',
  status: 'open',
  status_reason: null,
  from_product_id: 'from',
  to_product_id: 'to',
  effective_at: '2027-02-01T09:00:00Z',
  cutoff_at: '2027-02-01T08:00:00Z',
  requested_at: '2027-01-10T09:00:00Z',
  status_changed_at: '2027-01-10T09:00:00Z',
  applied_at: null,
  stripe_schedule_id: 'sub_sched_1',
  stripe_released_at: null,
  ...over,
});
const before = new Date('2027-01-20T00:00:00Z');

describe('plan section state', () => {
  it('no request: nothing pending, a request may be made', () => {
    const s = planSectionState([], before);
    expect(s).toEqual({ kind: 'none' });
    expect(mayRequest(s, false, 'active')).toBe(true);
  });

  it('open before the cutoff: requested, replace and withdraw allowed', () => {
    const s = planSectionState([row({})], before);
    expect(s).toMatchObject({ kind: 'requested', afterCutoff: false });
    expect(mayRequest(s, false, 'active')).toBe(true);
  });

  it('open after the cutoff: no controls', () => {
    const s = planSectionState([row({})], new Date('2027-02-01T08:00:00Z'));
    expect(s).toMatchObject({ kind: 'requested', afterCutoff: true });
    expect(mayRequest(s, false, 'active')).toBe(false);
  });

  it('pending is processing; stalled and applied-but-unreleased are reconciling; no controls', () => {
    for (const r of [row({ status: 'pending' }), row({ status: 'stalled' }), row({ status: 'applied' })]) {
      const s = planSectionState([r], before);
      expect(['processing', 'reconciling']).toContain(s.kind);
      expect(mayRequest(s, false, 'active')).toBe(false);
    }
  });

  it('applied and released: history line; a new request may be made', () => {
    const s = planSectionState(
      [row({ status: 'applied', applied_at: '2027-02-01T09:00:00Z', stripe_released_at: '2027-02-01T10:00:00Z' })],
      before,
    );
    expect(s.kind).toBe('applied');
    expect(mayRequest(s, false, 'active')).toBe(true);
  });

  it('withdrawn reasons are given in plain words', () => {
    expect(planSectionState([row({ status: 'withdrawn', status_reason: 'customer' })], before)).toMatchObject({
      kind: 'withdrawn',
      reason: 'withdrawn by you',
    });
    expect(planSectionState([row({ status: 'withdrawn', status_reason: 'refund' })], before)).toMatchObject({
      reason: 'withdrawn because the current period was refunded',
    });
    expect(planSectionState([row({ status: 'withdrawn', status_reason: 'unknown' })], before)).toMatchObject({
      reason: 'withdrawn after a billing change',
    });
  });

  it('superseded rows are history only: the latest live request decides', () => {
    const s = planSectionState(
      [
        row({ id: 'a', status: 'superseded', requested_at: '2027-01-12T09:00:00Z' }),
        row({ id: 'b', status: 'open', requested_at: '2027-01-11T09:00:00Z' }),
      ],
      before,
    );
    expect(s).toMatchObject({ kind: 'requested', request: { id: 'b' } });
  });

  it('cancellation scheduled or a subscription that is not active: no request controls', () => {
    expect(mayRequest({ kind: 'none' }, true, 'active')).toBe(false);
    expect(mayRequest({ kind: 'none' }, false, 'past_due')).toBe(false);
  });
});

describe('credits page switch gate (§6.5)', () => {
  const page = readFileSync('app/(dashboard)/dashboard/credits/page.tsx', 'utf8');
  it('reads the switch before reading requests and renders the section only when it is on', () => {
    expect(page).toMatch(/const planChangesOn = canBuy && subscribed && current \? await planChangesEnabled\(/);
    expect(page.indexOf('planChangesEnabled(')).toBeLessThan(page.indexOf(".from('plan_change_requests')"));
    expect(page).toMatch(/if \(planChangesOn && current\)/);
    expect(page).toMatch(/\{subscribed && planChangesOn \? \(\s*<PlanChangeSection/);
  });
  it('the current plan comes from subscriptions, never from a request', () => {
    expect(page).toMatch(/const currentKey = current \? productNames\.get\(current\.credit_product_id as string\)/);
  });
});
