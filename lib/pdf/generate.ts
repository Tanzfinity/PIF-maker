/**
 * Final PIF generation job (kind `pif_generation`, Milestone 5).
 *
 *   1. Load the generation job and its frozen version snapshot (never the live record).
 *   2. Check every referenced original still matches its recorded SHA-256 in the database, and
 *      re-hash the CPSR's stored bytes (its fingerprint is printed in the PIF).
 *   3. Render with Chromium (two passes for contents page numbers) and verify the output.
 *   4. Store the PDF in `generated` (never overwritten) and call commit_generation, which records the
 *      rendition and consumes the reserved credit in the same transaction.
 *
 * Any failure before commit leaves the credit reserved for the retry; a job that dies releases it
 * (app.on_job_dead). Nothing here ever charges a credit: only commit_generation does.
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { JobError, type ClaimedJob } from '@/lib/jobs/errors';
import { fault } from '@/lib/jobs/faults';
import { checkDeadline, type JobContext } from '@/lib/jobs/deadline';
import { SNAPSHOT_VERSION, snapshotCpsr, type FinalSnapshot } from '@/lib/pif/snapshot';
import { hashObject, StorageError, writeGenerated, readObject } from '@/lib/storage';
import { sha256Hex } from '@/lib/storage/inspect';
import { RENDERER, renderPif } from './render';
import { TEMPLATE_VERSION, type RenderMeta } from './template';

type VersionRow = {
  id: string;
  pif_record_id: string;
  major_no: number;
  minor_no: number;
  snapshot: FinalSnapshot;
  content_hash: string;
  material_hash: string;
  materiality_rules_version: string;
  charge_type: string;
  material_changes: unknown[];
  created_at: string;
  generated_at: string | null;
};

const VERSION_COLUMNS =
  'id, pif_record_id, major_no, minor_no, snapshot, content_hash, material_hash, materiality_rules_version, charge_type, material_changes, created_at, generated_at';

export async function loadVersion(db: SupabaseClient, versionId: string): Promise<VersionRow> {
  const { data, error } = await db.from('pif_versions').select(VERSION_COLUMNS).eq('id', versionId).maybeSingle();
  if (error) throw new JobError('LOAD_FAILED', 'could not load version');
  if (!data) throw new JobError('NOT_FOUND', 'version not found', false);
  const v = data as VersionRow;
  if (v.snapshot?.snapshotVersion !== SNAPSHOT_VERSION) {
    throw new JobError('SNAPSHOT_UNSUPPORTED', 'version snapshot cannot be rendered', false);
  }
  return v;
}

/** The revision history printed in the PDF: only versions that were generated. A failed one is not a revision. */
export async function versionHistory(db: SupabaseClient, v: VersionRow): Promise<RenderMeta['history']> {
  let q = db
    .from('pif_versions')
    .select('major_no, minor_no, charge_type, created_at, material_changes')
    .eq('pif_record_id', v.pif_record_id);
  // A new copy lists what had been generated when its version was; a first PDF, all that has been, and itself.
  q = v.generated_at ? q.lte('generated_at', v.generated_at) : q.or(`generated_at.not.is.null,id.eq.${v.id}`);
  const { data, error } = await q.order('major_no').order('minor_no');
  if (error) throw new JobError('LOAD_FAILED', 'could not load version history');
  return (data ?? []).map((x) => ({
    label: `${x.major_no}.${x.minor_no}`,
    createdAt: x.created_at as string,
    chargeType: x.charge_type as string,
    changes: Array.isArray(x.material_changes) ? x.material_changes.length : 0,
  }));
}

/**
 * The originals named in a snapshot must still exist with the same fingerprint. The database row is
 * compared for every document; `rehash` also re-reads the stored bytes.
 */
export async function verifyOriginals(
  db: SupabaseClient,
  s: FinalSnapshot,
  opts: {
    rehash: 'cpsr' | 'all';
    context: string;
    onBytes?: (id: string, bytes: Uint8Array) => void;
    signal?: AbortSignal;
  },
) {
  const ids = s.documents.map((d) => d.id);
  if (!ids.length) return;
  const found = [];
  // In parts: the ids travel in the address of the request, which has a length limit.
  for (let n = 0; n < ids.length; n += 100) {
    const { data, error } = await db
      .from('pif_documents')
      .select('id, status, storage_bucket, storage_path, sha256, deletion_requested_at')
      .in('id', ids.slice(n, n + 100));
    if (error) throw new JobError('LOAD_FAILED', 'could not load documents');
    found.push(...data);
  }
  const rows = new Map(found.map((r) => [r.id as string, r]));
  for (const d of s.documents) {
    const row = rows.get(d.id);
    if (!row || row.status !== 'available' || row.sha256 !== d.sha256) {
      throw new JobError('DOCUMENT_CHANGED', 'a referenced original is no longer available unchanged', false);
    }
    if (opts.rehash === 'all' || d.kind === 'cpsr') {
      // A deadline stops the work between documents; it is never recorded as an integrity failure.
      checkDeadline(opts.signal);
      let bytes: Uint8Array;
      try {
        bytes = await readObject(row.storage_bucket as 'documents', row.storage_path as string, db);
      } catch (e) {
        if (e instanceof StorageError && e.code === 'NOT_FOUND') {
          await db.rpc('record_integrity_check', { p_document: d.id, p_ok: false, p_context: opts.context });
          throw new JobError('INTEGRITY_FAILED', 'a stored original is missing', false);
        }
        throw new JobError('STORAGE_FAILED', 'could not read a stored original');
      }
      const ok = sha256Hex(bytes) === d.sha256;
      await db.rpc('record_integrity_check', { p_document: d.id, p_ok: ok, p_context: opts.context });
      if (!ok) throw new JobError('INTEGRITY_FAILED', 'a stored original does not match its recorded hash', false);
      opts.onBytes?.(d.id, bytes);
    }
  }
}

export async function pifGenerationHandler(
  job: ClaimedJob,
  deps: {
    db: SupabaseClient;
    executablePath?: string | (() => Promise<string | undefined>);
    timeoutSeconds: number;
    /** Throws when generation is switched off (./jobs.ts). Asked first, and again before the commit. */
    checkSwitch?: () => Promise<void>;
  },
  ctx?: JobContext,
) {
  const signal = ctx?.signal;
  await deps.checkSwitch?.();
  const genId = job.payload.generation_job_id;
  if (typeof genId !== 'string') throw new JobError('BAD_PAYLOAD', 'generation_job_id missing', false);
  const { db } = deps;
  const { data: g, error } = await db
    .from('generation_jobs')
    .select('id, organisation_id, pif_version_id, kind, status')
    .eq('id', genId)
    .maybeSingle();
  if (error) throw new JobError('LOAD_FAILED', 'could not load generation job');
  if (!g) throw new JobError('NOT_FOUND', 'generation job not found', false);

  const v = await loadVersion(db, g.pif_version_id as string);
  const s = v.snapshot;
  if (!snapshotCpsr(s)) throw new JobError('NOT_ELIGIBLE', 'the version has no CPSR', false);
  await verifyOriginals(db, s, { rehash: 'cpsr', context: 'generation', signal });

  const { count } = await db
    .from('pif_documents')
    .select('id', { count: 'exact', head: true })
    .eq('pif_version_id', v.id);
  const meta: RenderMeta = {
    versionId: v.id,
    recordId: v.pif_record_id,
    majorNo: v.major_no,
    minorNo: v.minor_no,
    chargeType: g.kind === 'rerender' ? 'rerender' : v.charge_type,
    rendition: (count ?? 0) + 1,
    generatedAt: new Date().toISOString(),
    generationJobId: genId,
    contentHash: v.content_hash,
    materialHash: v.material_hash,
    materialityRulesVersion: v.materiality_rules_version,
    history: await versionHistory(db, v),
  };

  let result;
  try {
    result = await renderPif(s, meta, {
      executablePath: deps.executablePath,
      timeoutSeconds: deps.timeoutSeconds,
      signal,
      deadline: ctx?.deadline,
    });
  } catch (e) {
    if (e instanceof JobError) throw e;
    throw new JobError('RENDER_FAILED', 'the PDF renderer failed');
  }
  await fault('generation:after-render');
  checkDeadline(signal);

  const path = `${g.organisation_id}/${v.pif_record_id}/${v.id}/${genId}.pdf`;
  let sha256 = sha256Hex(result.bytes);
  let size = result.bytes.length;
  let reused = false;
  try {
    await writeGenerated(path, result.bytes, 'application/pdf', db);
  } catch (e) {
    if (!(e instanceof StorageError) || e.code !== 'ALREADY_EXISTS') {
      throw new JobError('STORAGE_FAILED', 'could not store the PDF');
    }
    // An earlier attempt of this job stored its PDF but did not commit: commit that object.
    const existing = await hashObject('generated', path, db);
    sha256 = existing.sha256;
    size = existing.size;
    reused = true;
  }
  await fault('generation:after-upload');

  // When the object of an earlier attempt is committed, this attempt's render was discarded: the
  // metadata must describe the stored object, not the discarded render (Stage 4.4).
  const render = reused
    ? {
        template: TEMPLATE_VERSION,
        snapshot: s.snapshotVersion,
        renderer: RENDERER,
        reused_object: true,
        sha256,
        size_bytes: size,
        committed_at: meta.generatedAt,
      }
    : {
        template: TEMPLATE_VERSION,
        snapshot: s.snapshotVersion,
        renderer: RENDERER,
        renderer_version: result.chromiumVersion,
        rendered_at: meta.generatedAt,
        pages: result.pages,
        passes: result.passes,
        duration_ms: result.durationMs,
        conformance: result.conformance.version,
      };
  await fault('generation:before-commit');
  // Never start the commit after the deadline: the lease may be about to expire.
  checkDeadline(signal);
  await deps.checkSwitch?.();
  const { data: docId, error: commitError } = await db.rpc('commit_generation', {
    p_generation_job_id: genId,
    p_lease: job.lease_token,
    p_storage_path: path,
    p_sha256: sha256,
    p_size_bytes: size,
    p_render: render,
  });
  if (commitError) {
    if (/STALE_LEASE/.test(commitError.message)) throw new JobError('STALE_LEASE', 'lease lost', false);
    // The lease ran out before the commit (not yet reaped): retry; the next attempt reuses the object.
    if (/LEASE_EXPIRED/.test(commitError.message)) throw new JobError('LEASE_EXPIRED', 'lease expired', true);
    throw new JobError('COMMIT_FAILED', 'could not commit the generated PIF');
  }
  await fault('generation:after-commit');
  return { document_id: docId, pages: result.pages, duration_ms: result.durationMs, size };
}
