/**
 * The Documents and Change history pages read through the signed-in user's own access (RLS). These
 * tests run the real loaders with real sessions against the LOCAL stack: another organisation sees
 * nothing even when it asks with this organisation's id, and only admins see account activity.
 * Signs in three times (owner, viewer, outsider).
 */
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createT } from '@/lib/i18n/translate';
import { loadActivity, loadChanges } from '@/lib/pif/change-log-load';
import { loadDocumentPage, PAGE_SIZE } from '@/lib/pif/document-centre';
import { addMember, one, pool } from './helpers';
import { newUser, signIn } from './n10-support';

const t = createT('en', {});
const HASH = 'c'.repeat(64);
let org: string;
let product: string;
let otherProduct: string;
let record: string;
let owner: SupabaseClient;
let viewer: SupabaseClient;
let outsider: SupabaseClient;

const orgOf = async (userId: string) =>
  (
    await one<{ organisation_id: string }>(
      `select organisation_id from public.organisation_members where user_id = $1 order by created_at limit 1`,
      [userId],
    )
  ).organisation_id;
const addDocument = async (name: string, more: { record?: string | null; supersedes?: string; status?: string } = {}) =>
  (
    await one<{ id: string }>(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, status, sha256, supersedes_id)
       values ($1, $2, 'gmp', 'documents', $3, $4, 'application/pdf', 2048, $5::public.document_status, $6, $7) returning id`,
      [
        org,
        more.record === undefined ? record : more.record,
        `test/${randomUUID()}`,
        name,
        more.status ?? 'available',
        HASH,
        more.supersedes ?? null,
      ],
    )
  ).id;

beforeAll(async () => {
  const [a, v, x] = [await newUser('hist-owner'), await newUser('hist-viewer'), await newUser('hist-outsider')];
  org = await orgOf(a.id);
  await addMember(org, v.id, 'viewer');
  const c = await pool.connect();
  try {
    // As the owner, so that the history names a person.
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: a.id })]);
    const add = async (name: string) =>
      (await c.query(`insert into public.products (organisation_id, name) values ($1, $2) returning id`, [org, name]))
        .rows[0].id as string;
    product = await add('Test Oat Cream');
    otherProduct = await add('Test Lip Balm');
    record = (
      await c.query(
        `insert into public.pif_records (organisation_id, product_id, market, regulatory_profile_id)
         select $1, $2, 'GB', id from public.regulatory_profiles where market = 'GB' and status <> 'retired'
          order by version desc limit 1 returning id`,
        [org, product],
      )
    ).rows[0].id;
    await c.query('commit');
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: a.id })]);
    await c.query(
      `update public.pif_sections set data = '{"method": "Weigh, mix, fill."}' where pif_record_id = $1 and step = 4`,
      [record],
    );
    await c.query('commit');
  } finally {
    c.release();
  }
  await pool.query(`update public.profiles set full_name = 'Hist Owner' where id = $1`, [a.id]);
  const first = await addDocument('gmp_100%-v1.pdf');
  await addDocument('gmp-v2.pdf', { supersedes: first });
  await addDocument('letter.pdf', { record: null });
  await pool.query(
    `insert into public.audit_logs (organisation_id, actor_user_id, actor_type, action, target_table, target_id, metadata)
     values ($1, $2, 'user', 'document.downloaded', 'pif_documents', $3, '{"sha256": "secret-metadata"}'),
            ($1, $2, 'user', 'admin.test_hidden', null, null, '{}')`,
    [org, a.id, first],
  );
  owner = await signIn(a.email);
  viewer = await signIn(v.email);
  outsider = await signIn(x.email);
}, 60_000);

afterAll(async () => {
  await pool.end();
});

describe('another organisation', () => {
  it('sees no document, change or activity, with or without filters', async () => {
    expect(await loadDocumentPage(outsider, org, { page: 1 })).toMatchObject({ rows: [], total: 0 });
    expect(await loadDocumentPage(outsider, org, { page: 1, product, q: 'gmp' })).toMatchObject({ rows: [], total: 0 });
    expect(await loadChanges(outsider, org, {}, t)).toEqual({ entries: [], next: null, partial: false });
    expect(await loadChanges(outsider, org, { product, kind: 'pif' }, t)).toMatchObject({ entries: [] });
    expect(await loadActivity(outsider, org, undefined, t)).toMatchObject({ entries: [] });
    // Its own pages hold nothing of the first organisation either.
    const own = await orgOf((await outsider.auth.getUser()).data.user!.id);
    expect(await loadDocumentPage(outsider, own, { page: 1, product })).toMatchObject({ total: 0 });
    expect(JSON.stringify(await loadChanges(outsider, own, {}, t))).not.toContain('Test Oat Cream');
  });
});

describe('members', () => {
  it('a viewer sees the documents, the replaced version and the link to the PIF', async () => {
    const page = (await loadDocumentPage(viewer, org, { page: 1 }))!;
    expect(page.total).toBe(3);
    const byName = Object.fromEntries(page.rows.map((r) => [r.original_filename, r]));
    expect(byName['gmp-v2.pdf'].pif_records).toMatchObject({
      id: record,
      market: 'GB',
      products: { name: 'Test Oat Cream' },
    });
    expect(byName['letter.pdf'].pif_records).toBeNull();
    expect([...page.replaced]).toEqual([byName['gmp_100%-v1.pdf'].id]);
    expect(JSON.stringify(page.rows)).not.toContain(HASH);
  });

  it('filters by name as typed, type, status and product', async () => {
    const names = async (f: object) =>
      (await loadDocumentPage(viewer, org, { page: 1, ...f }))!.rows.map((r) => r.original_filename).sort();
    expect(await names({ q: '100%' })).toEqual(['gmp_100%-v1.pdf']);
    expect(await names({ q: 'gmp_' })).toEqual(['gmp_100%-v1.pdf']);
    expect(await names({ q: 'GMP' })).toEqual(['gmp-v2.pdf', 'gmp_100%-v1.pdf']);
    expect(await names({ product })).toEqual(['gmp-v2.pdf', 'gmp_100%-v1.pdf']);
    expect(await names({ product: otherProduct })).toEqual([]);
    expect(await names({ status: 'rejected' })).toEqual([]);
    expect(await names({ kind: 'cpsr' })).toEqual([]);
  });

  it('a viewer reads the changes in plain sentences, without identifiers', async () => {
    const page = (await loadChanges(viewer, org, {}, t))!;
    const sentences = page.entries.map((e) => e.sentence);
    expect(sentences).toContain('Method of manufacture added in Test Oat Cream, Great Britain');
    expect(sentences).toContain('PIF started for Test Oat Cream, Great Britain');
    expect(sentences).toContain('Test Lip Balm added');
    const method = page.entries.find((e) => e.sentence.startsWith('Method'))!;
    expect(method).toMatchObject({ actor: 'Hist Owner', changes: [{ before: '', after: 'Weigh, mix, fill.' }] });
    const shown = JSON.stringify(
      page.entries.map(({ sentence, actor, changes, group }) => [sentence, actor, changes, group?.items]),
    );
    expect(shown).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(shown).not.toContain(HASH);
    expect(shown).not.toContain('test/');
  });

  it('filters changes by product and kind', async () => {
    const of = async (f: object) => (await loadChanges(viewer, org, f, t))!.entries.map((e) => e.sentence);
    expect(await of({ product: otherProduct })).toEqual(['Test Lip Balm added']);
    expect(await of({ product, kind: 'pif' })).toEqual([
      'Method of manufacture added in Test Oat Cream, Great Britain',
      'PIF started for Test Oat Cream, Great Britain',
    ]);
  });

  it('only the owner sees account activity, without metadata', async () => {
    expect(await loadActivity(viewer, org, undefined, t)).toMatchObject({ entries: [] });
    const seen = (await loadActivity(owner, org, undefined, t))!.entries;
    expect(seen.map((e) => [e.sentence, e.actor])).toEqual([['gmp_100%-v1.pdf downloaded', 'Hist Owner']]);
    expect(JSON.stringify(seen)).not.toContain('secret-metadata');
  });

  it('pages documents in a stable order even when they share a time', async () => {
    await pool.query(
      `insert into public.pif_documents (organisation_id, pif_record_id, kind, storage_bucket, storage_path,
         original_filename, mime_type, size_bytes, status)
       select $1, $2, 'stability', 'quarantine', 'test/' || gen_random_uuid(), 'bulk-' || n || '.pdf', 'application/pdf', 10, 'quarantined'
         from generate_series(1, $3::int) n`,
      [org, record, PAGE_SIZE + 5],
    );
    const pages = await Promise.all(
      [1, 2, 3].map((page) => loadDocumentPage(viewer, org, { page, kind: 'stability' })),
    );
    expect(pages.map((p) => p!.rows.length)).toEqual([PAGE_SIZE, 5, 0]);
    expect(new Set(pages.flatMap((p) => p!.rows.map((r) => r.id))).size).toBe(PAGE_SIZE + 5);
    expect(pages[2]!.total).toBe(PAGE_SIZE + 5);
  });
});
