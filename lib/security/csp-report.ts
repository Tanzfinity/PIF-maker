/** Reduces untrusted CSP violation reports to a few fields, without query strings. */
type Violation = { directive: string; blocked: string; document: string; disposition: string };

const strip = (v: unknown) => {
  if (typeof v !== 'string') return '';
  try {
    const u = new URL(v);
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return v.replace(/[^\w:'-]/g, '').slice(0, 60);
  }
};

export function parseCspReports(body: unknown): Violation[] {
  const items: Record<string, unknown>[] = [];
  if (Array.isArray(body)) {
    for (const r of body.slice(0, 20)) {
      if (r && typeof r === 'object' && (r as { type?: string }).type === 'csp-violation') {
        items.push(((r as { body?: Record<string, unknown> }).body ?? {}) as Record<string, unknown>);
      }
    }
  } else if (body && typeof body === 'object' && 'csp-report' in body) {
    const r = (body as Record<string, Record<string, unknown>>)['csp-report'];
    if (r && typeof r === 'object') {
      items.push({
        effectiveDirective: r['effective-directive'] ?? r['violated-directive'],
        blockedURL: r['blocked-uri'],
        documentURL: r['document-uri'],
        disposition: r.disposition,
      });
    }
  }
  return items.map((i) => ({
    directive: strip(i.effectiveDirective),
    blocked: strip(i.blockedURL),
    document: strip(i.documentURL),
    disposition: strip(i.disposition) || 'report',
  }));
}
