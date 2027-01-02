/** The product counter (migration 20270102004000). Every number comes from the database. */
import 'server-only';
import { serviceClient } from '@/lib/database/service';
import { check } from '@/lib/pif/action';

export type Allowance = {
  /** The switch product_limits: while it is off, nothing is limited and no counter is shown. */
  enforced: boolean;
  plan: 'free' | 'maker' | 'studio' | 'brand';
  /** Products of the plan. For a free account: PIFs, and the same number of labels. */
  limit: number;
  products: number;
  pifs: number;
  labels: number;
  /** The product asked about already has its place. */
  has_place: boolean;
};

export async function productAllowance(org: string, user: string, productId?: string): Promise<Allowance> {
  return check(
    await serviceClient().rpc('product_allowance', { p_org: org, p_actor: user, p_product: productId ?? null }),
  ) as Allowance;
}
