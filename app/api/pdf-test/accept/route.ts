/**
 * TEMPORARY, for one owner-approved generation test on the London preview (D36, 1 January 2027); removed after it.
 * The preview has no virus scanner, so every upload stays quarantined (D4). This finishes the normal scan step for
 * three invented files of this repository only, recognised by SHA-256 and scanned with ClamAV beforehand. Any other
 * file stays quarantined. Preview deployments only; owners of the document's business only.
 */
import { getMemberships, getUser, hasRole } from '@/lib/auth/session';
import { serviceClient } from '@/lib/database/service';
import { scanDocument } from '@/lib/documents/scan';
import { sha256Hex } from '@/lib/storage/inspect';
import type { MalwareScanner } from '@/lib/storage/scanner';

export const maxDuration = 60;

const SAMPLES = new Set([
  'fb14abc4293eaf982f0ba2cc67b1f3cd3ca9d3a9b707ef7ee72809e518fa3339', // sample-cpsr-signed.pdf
  'a4e8408edeed627eee55a153a2a5ae8d71ae4f25c4c16aff0c765ba4baa88cf9', // docs/gmp-statement.pdf
  '4c5324e4a4812eb4c8e4af4c33d522696fb81feb578c0883a3a97c75b0cbcc7f', // docs/claims-consumer-study.pdf
]);

const sampleFiles: MalwareScanner = {
  engine: 'sample-fingerprint',
  async scan(bytes) {
    return SAMPLES.has(sha256Hex(bytes))
      ? { verdict: 'clean', engine: 'sample-fingerprint' }
      : { verdict: 'unavailable', engine: 'sample-fingerprint' };
  },
};

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return new Response(null, { status: 404 });
  // Same origin only: the session cookie alone is not enough.
  if (request.headers.get('origin') !== new URL(request.url).origin) return new Response(null, { status: 403 });
  if (!(await getUser())) return new Response(null, { status: 401 });
  const owned = (await getMemberships()).filter((m) => hasRole(m.role, 'owner')).map((m) => m.organisationId);
  const db = serviceClient();
  const { data, error } = await db
    .from('pif_documents')
    .select('id, kind')
    .in('organisation_id', owned)
    .eq('status', 'quarantined')
    .limit(5);
  if (error) return Response.json({ error: 'read failed' }, { status: 500 });
  const done = [];
  for (const d of data) {
    const r = await scanDocument(d.id, { db, scanner: sampleFiles, maxBytes: 1024 * 1024 });
    done.push({ kind: d.kind, outcome: r.outcome });
  }
  return Response.json(done);
}
