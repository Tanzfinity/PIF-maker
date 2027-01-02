/** Downloads one label as a print-ready PDF. Nothing is stored and no credit is used. */
import { serverEnv } from '@/lib/config';
import { userClient } from '@/lib/database/server';
import { loadLabel } from '@/lib/labels/load';
import { labelPdf, LabelTooSmall } from '@/lib/labels/pdf';
import { currentOrg } from '@/lib/pif/context';
import { consume } from '@/lib/security/rate-limit';
import { downloadFilename } from '@/lib/storage/inspect';

export const maxDuration = 60;

/** Printing starts a browser, so each organisation has an hourly limit (an engineering value). */
const LIMIT = { max: 60, windowSeconds: 3600 };

export async function GET(
  request: Request,
  { params }: RouteContext<'/dashboard/products/[productId]/labels/[labelId]/pdf'>,
) {
  const { productId, labelId } = await params;
  const { org } = await currentOrg();
  const label = await loadLabel(await userClient(), org.organisationId, productId, labelId);
  if (!label) return new Response(null, { status: 404 });
  const back = (problem: string) =>
    new Response(null, {
      status: 303,
      headers: { Location: `/dashboard/products/${productId}/labels/${labelId}?problem=${problem}` },
    });
  if (!(await consume('label-pdf', org.organisationId, LIMIT))) return back('limit');
  try {
    const { bytes } = await labelPdf(label.input, label.size, {
      finished: label.state === 'finished',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(50_000)]),
      browserPath: serverEnv().PDF_CHROMIUM_PATH,
    });
    const name = downloadFilename(`${label.product.name} - ${label.row.name}`, 'application/pdf');
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="label.pdf"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    if (e instanceof LabelTooSmall) return back('size');
    // The name only: the message could contain customer text.
    console.error('label pdf failed', e instanceof Error ? e.name : 'unknown');
    return back('failed');
  }
}
