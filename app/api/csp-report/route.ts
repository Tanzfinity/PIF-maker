/**
 * Receives Content Security Policy violation reports (Milestone 6 Stage 1, report-only phase).
 * Accepts the legacy `application/csp-report` body and the Reporting API list. Reports are
 * untrusted: size-limited, rate-limited per address, reduced to a few fields without query
 * strings, and written to the server log. Nothing in a report is stored or acted on.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { parseCspReports } from '@/lib/security/csp-report';
import { consume, clientIp } from '@/lib/security/rate-limit';

const MAX_BYTES = 16 * 1024;

export async function POST(request: NextRequest) {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/(csp-report|reports\+json|json)\b/.test(type)) {
    return new NextResponse(null, { status: 415 });
  }
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_BYTES) return new NextResponse(null, { status: 413 });
  if (!(await consume('csp-report:ip', await clientIp(), { max: 300, windowSeconds: 600 }))) {
    return new NextResponse(null, { status: 429 });
  }
  const text = await request.text();
  if (text.length > MAX_BYTES) return new NextResponse(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const violations = parseCspReports(body);
  for (const v of violations) console.warn('[csp-report]', JSON.stringify(v));
  return new NextResponse(null, { status: 204 });
}
