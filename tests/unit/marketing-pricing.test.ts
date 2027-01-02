/**
 * The public price cards show the plans by number of products (owner approval of 2 January 2027), monthly
 * and yearly, and no credit plan or credit pack. Every amount comes from lib/plans/catalogue.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanCards } from '@/components/marketing/prices';
import { formatPrice } from '@/lib/marketing/pricing';
import { planAmount, PLANS } from '@/lib/plans/catalogue';

const root = path.resolve(import.meta.dirname, '../..');

/** Every source file of the public pages. */
const publicSources = ['app/(marketing)', 'components/marketing', 'lib/marketing'].flatMap((dir) =>
  (readdirSync(path.join(root, dir), { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => [`${dir}/${f}`, readFileSync(path.join(root, dir, f), 'utf8')] as const),
);

describe('advertised plans', () => {
  it('are the four approved plans, and a year costs ten months', () => {
    expect(PLANS.map((p) => [p.name, p.products, planAmount(p, 'month'), planAmount(p, 'year')])).toEqual([
      ['Free', 5, 0, 0],
      ['Maker', 30, 700, 7000],
      ['Studio', 70, 1500, 15000],
      ['Brand', 300, 2900, 29000],
    ]);
    for (const p of PLANS) expect(planAmount(p, 'year')).toBe(10 * planAmount(p, 'month'));
  });

  it('are all on the price cards, with the monthly price first', () => {
    const html = renderToStaticMarkup(createElement(PlanCards, { title: null, lead: null }));
    for (const p of PLANS) {
      const card = html.split(`data-testid="plan-card-${p.key}"`)[1]?.split('data-testid=')[0] ?? '';
      expect(card, p.key).toContain(`>${p.name}</h3>`);
      expect(card, p.key).toContain(`>${formatPrice(p.monthMinor, 'en')}</span>`);
      expect(card, p.key).toContain(
        p.key === 'free' ? '5 finished PIFs in total' : `${p.products} products at one time`,
      );
    }
  });

  it('write whole pounds without pence, and keep pence where there are some', () => {
    expect(formatPrice(700, 'en')).toBe('£7');
    expect(formatPrice(29000, 'en')).toBe('£290');
    expect(formatPrice(645, 'en')).toBe('£6.45');
  });

  it('are the only offer: no public page mentions credits or the earlier price list', () => {
    expect(publicSources.length).toBeGreaterThan(10);
    for (const [file, text] of publicSources) {
      expect(text, file).not.toMatch(/\bcredits?\b/i);
      expect(text, file).not.toContain('lib/payments');
    }
  });
});
