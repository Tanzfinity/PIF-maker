/**
 * Stage 4 invariants, checked after every chaos test (Milestone 6 Stage 4.0).
 *
 *   I1 no lost customer document: every available original, committed generated PIF and ready
 *      export package is stored with exactly its recorded SHA-256 and size; every quarantined
 *      upload still has its staging object.
 *   I2 no duplicate final output: at most one document per generation job (its own storage path),
 *      exactly one for a succeeded job and none for a dead one; at most one active generation job
 *      per version; every committed document is referenced by at most one generation job.
 *   I3 correct credits: stored balances equal the ledger; every reservation has exactly one
 *      reservation entry and at most one settlement matching its status; no reservation is held
 *      for an ended job; nothing is held on a balance unless a live job holds it.
 *   Plus job/generation-row agreement (a job's state and its generation row agree).
 *
 * Returns the list of violations (empty when everything holds); `assertJobInvariants` throws.
 * The query runner can be a transaction client, so a test can corrupt rows, check, and roll back.
 */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { pool } from '../integration/db/helpers';

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
const viaPool: Q = async (text, params = []) => (await pool.query(text, params)).rows;

type InvariantOptions = {
  q?: Q;
  storage?: SupabaseClient;
  /**
   * Allows one temporary state, and only where it is recorded: a job ended by recovery isolation whose
   * credit is held until the next sweep. Off by default, so every check after a sweep is strict.
   */
  beforeSweep?: boolean;
};

export async function jobInvariantViolations(orgIds: string[], opts: InvariantOptions = {}): Promise<string[]> {
  const q = opts.q ?? viaPool;
  // R-1 (migration 3920): recovery ended this job and recorded it, and its credit is still held.
  const isolatedHeld = opts.beforeSweep
    ? `exists (select 1 from app.job_recovery_failures f join public.credit_reservations h on h.id = g.reservation_id
                where f.subject_type = 'job' and f.subject_id = j.id and j.status = 'dead'
                  and j.last_error_code = 'RECOVERY_FAILED' and h.status = 'held'
                  and g.status in ('queued', 'running'))`
    : 'false';
  const out: string[] = [];
  const add = (label: string, rows: unknown[]) => {
    for (const r of rows) out.push(`${label}: ${JSON.stringify(r)}`);
  };

  // I3: balances equal the ledger.
  for (const org of orgIds) add('I3 balance≠ledger', await q(`select * from public.reconcile_balances($1)`, [org]));

  // I3: one reservation entry, at most one settlement, matching the status.
  add(
    'I3 reservation entries',
    await q(
      `select r.id, r.status,
              count(*) filter (where t.type = 'reservation')::int as reserved,
              count(*) filter (where t.type = 'pif_generation')::int as consumed,
              count(*) filter (where t.type = 'release')::int as released
         from public.credit_reservations r
         left join public.credit_transactions t on t.reservation_id = r.id
        where r.organisation_id = any($1)
        group by r.id, r.status
       having count(*) filter (where t.type = 'reservation') <> 1
           or (r.status = 'held' and count(*) filter (where t.type in ('pif_generation', 'release')) <> 0)
           or (r.status = 'consumed' and (count(*) filter (where t.type = 'pif_generation') <> 1
                                         or count(*) filter (where t.type = 'release') <> 0))
           or (r.status = 'released' and (count(*) filter (where t.type = 'release') <> 1
                                         or count(*) filter (where t.type = 'pif_generation') <> 0))`,
      [orgIds],
    ),
  );

  // I3: no reservation held for an ended job; consumed ⇔ succeeded; released ⇒ not succeeded.
  add(
    'I3 reservation vs job',
    await q(
      `select g.id as generation_job, g.status as generation, j.status as job, r.status as reservation
         from public.generation_jobs g
         join public.credit_reservations r on r.id = g.reservation_id
         join public.jobs j on j.id = g.job_id
        where g.organisation_id = any($1) and not ${isolatedHeld}
          and ((r.status = 'held' and j.status in ('succeeded', 'dead', 'cancelled'))
            or (r.status = 'consumed' and g.status <> 'succeeded')
            or (g.status = 'succeeded' and r.status <> 'consumed')
            or (r.status = 'released' and g.status = 'succeeded'))`,
      [orgIds],
    ),
  );

  // I3: credits held on a balance are held by live reservations only.
  add(
    'I3 held balance',
    await q(
      `select b.organisation_id, b.purchased_held,
              (select count(*)::int from public.credit_reservations r
                where r.organisation_id = b.organisation_id and r.status = 'held' and r.source = 'purchased') as held
         from public.credit_balances b
        where b.organisation_id = any($1)
          and b.purchased_held <> (select count(*) from public.credit_reservations r
                                    where r.organisation_id = b.organisation_id and r.status = 'held'
                                      and r.source = 'purchased')`,
      [orgIds],
    ),
  );

  // Job state and generation row agree.
  add(
    'job vs generation row',
    await q(
      `select g.id, g.status as generation, j.status as job
         from public.generation_jobs g join public.jobs j on j.id = g.job_id
        where g.organisation_id = any($1) and not ${isolatedHeld}
          and not ((j.status = 'succeeded' and g.status = 'succeeded')
                or (j.status = 'dead' and g.status in ('dead', 'failed'))
                or (j.status = 'cancelled' and g.status = 'cancelled')
                or (j.status in ('queued', 'retry_scheduled') and g.status = 'queued')
                or (j.status = 'running' and g.status = 'running'))`,
      [orgIds],
    ),
  );

  // I2: documents per generation job. A job writes only to its own path (…/<generation job>.pdf);
  // a succeeded job has exactly one output, a job that did not succeed has none.
  add(
    'I2 documents per generation job',
    await q(
      `select g.id, g.status, g.output_document_id, count(d.id)::int as documents
         from public.generation_jobs g
         left join public.pif_documents d
           on d.kind = 'generated_pif' and d.storage_path like '%/' || g.id::text || '.pdf'
        where g.organisation_id = any($1)
        group by g.id, g.status, g.output_document_id
       having count(d.id) > 1
           or (g.status = 'succeeded' and (g.output_document_id is null
                or (count(d.id) = 1 and not bool_or(d.id = g.output_document_id))))
           or (g.status <> 'succeeded' and (count(d.id) <> 0 or g.output_document_id is not null))`,
      [orgIds],
    ),
  );
  add(
    'I2 active jobs per version',
    await q(
      `select pif_version_id, count(*)::int as active from public.generation_jobs
        where organisation_id = any($1) and status in ('queued', 'running')
        group by pif_version_id having count(*) > 1`,
      [orgIds],
    ),
  );
  add(
    'I2 output referenced twice',
    await q(
      `select output_document_id, count(*)::int as n from public.generation_jobs
        where organisation_id = any($1) and output_document_id is not null
        group by output_document_id having count(*) > 1`,
      [orgIds],
    ),
  );

  // I1: stored bytes match the records.
  if (opts.storage) {
    const docs = await q<{ id: string; status: string; bucket: string; path: string; sha256: string; size: string }>(
      `select id, status, storage_bucket as bucket, storage_path as path, sha256, size_bytes::text as size
         from public.pif_documents
        where organisation_id = any($1) and status in ('available', 'quarantined')`,
      [orgIds],
    );
    for (const d of docs) {
      const { data, error } = await opts.storage.storage.from(d.bucket).download(d.path);
      if (error || !data) {
        // An unreachable store is not a missing object: check the storage
        // catalogue before reporting I1, so an outage cannot be misread as
        // corruption (the harness must make no false corruption reports).
        const [row] = await q<{ n: number }>(
          `select count(*)::int as n from storage.objects where bucket_id = $1 and name = $2`,
          [d.bucket, d.path],
        );
        if (row?.n)
          throw new Error(
            `invariant check could not read stored objects (storage unreachable): ${error?.message ?? 'no data'}`,
          );
        out.push(`I1 missing object: ${JSON.stringify({ id: d.id, status: d.status, bucket: d.bucket })}`);
        continue;
      }
      if (d.status !== 'available') continue;
      const bytes = new Uint8Array(await data.arrayBuffer());
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (sha !== d.sha256 || String(bytes.length) !== d.size) {
        out.push(`I1 bytes differ: ${JSON.stringify({ id: d.id, sha256: d.sha256, stored: sha })}`);
      }
    }
    const exports = await q<{ id: string; path: string; sha256: string }>(
      `select id, storage_path as path, sha256 from public.pif_exports
        where organisation_id = any($1) and status = 'ready'`,
      [orgIds],
    );
    for (const e of exports) {
      const { data, error } = await opts.storage.storage.from('generated').download(e.path);
      const sha = data
        ? createHash('sha256')
            .update(new Uint8Array(await data.arrayBuffer()))
            .digest('hex')
        : null;
      if (error || sha !== e.sha256) out.push(`I1 export package: ${JSON.stringify({ id: e.id, stored: sha })}`);
    }
  }
  return out;
}

export async function assertJobInvariants(orgIds: string[], opts: InvariantOptions = {}) {
  const v = await jobInvariantViolations(orgIds, opts);
  if (v.length) throw new Error(`job invariants violated:\n${v.join('\n')}`);
}
