/**
 * Generates the fictional Milestone 5 acceptance fixtures (run once; outputs are committed):
 *
 *   sample-cpsr-signed.pdf   a fictional CPSR (Part A and Part B) with a real CMS detached
 *                            digital signature (adbe.pkcs7.detached) from a throwaway self-signed
 *                            certificate for a fictional assessor. The key is never kept.
 *   docs/*.pdf               fictional supporting documents (specification, GMP, stability, micro,
 *                            packaging, claims evidence, animal testing statements).
 *
 * Every page says FICTIONAL SAMPLE FOR SOFTWARE TESTING. No real business, person or assessment.
 * Usage: node tests/fixtures/pif/make-fixtures.mjs [chromium path]   (needs openssl on PATH)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const here = new URL('.', import.meta.url).pathname;
const executablePath = process.argv[2] || process.env.PW_CHROMIUM_PATH || undefined;
const BANNER = 'FICTIONAL SAMPLE FOR SOFTWARE TESTING — NOT A REAL DOCUMENT OR SAFETY ASSESSMENT';

const page = (title, body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<style>
@page { size: A4; margin: 22mm 20mm; }
body { font-family: 'DejaVu Serif', Georgia, serif; font-size: 10.5pt; line-height: 1.5; color: #222; }
.banner { border: 2px solid #a33; color: #a33; padding: 6px 10px; font: bold 9pt sans-serif; text-align: center; margin-bottom: 14px; }
h1 { font-size: 17pt; margin: 4px 0 2px; } h2 { font-size: 12.5pt; margin: 18px 0 6px; border-bottom: 1px solid #999; }
table { border-collapse: collapse; width: 100%; font-size: 9.5pt; } td, th { border: 1px solid #bbb; padding: 4px 6px; text-align: left; }
.sig { margin-top: 28px; border-top: 1px solid #333; width: 70mm; padding-top: 4px; font-size: 9.5pt; }
.script { font: italic 20pt 'DejaVu Serif', serif; color: #1d3b6b; }
</style></head><body><div class="banner">${BANNER}</div>${body}</body></html>`;

const CPSR = page(
  'CPSR — Calendula & Oat Restoring Night Balm (fictional sample)',
  `<h1>Cosmetic Product Safety Report</h1>
<p><strong>Product:</strong> Calendula &amp; Oat Restoring Night Balm (50 ml) — fictional<br>
<strong>Responsible Person:</strong> Hedgerow &amp; Thyme Botanicals Ltd (fictional), Unit 4, Example Business Park, Exampleton EX1 2AB<br>
<strong>Report reference:</strong> CPSR-FICT-2026-017 · <strong>Formula version:</strong> 3 · <strong>Date:</strong> 10 December 2026</p>
<h2>Part A — Cosmetic product safety information</h2>
<table><tr><th>Section</th><th>Summary (fictional)</th></tr>
<tr><td>1. Quantitative and qualitative composition</td><td>18 ingredients; see formula version 3 (attached to the PIF separately).</td></tr>
<tr><td>2. Physical/chemical characteristics and stability</td><td>Anhydrous balm. 12-week stability at 40 °C and 25 °C: no significant change (fictional data).</td></tr>
<tr><td>3. Microbiological quality</td><td>Anhydrous; water activity below 0.6. Challenge test reference CT-FICT-112.</td></tr>
<tr><td>4. Impurities, traces, packaging material</td><td>Aluminium tin with lacquered interior; compatibility study PK-FICT-08.</td></tr>
<tr><td>5. Normal and reasonably foreseeable use</td><td>Leave-on, face and body, adults, approx. 0.5 g per application, once daily.</td></tr>
<tr><td>6. Exposure to the cosmetic product</td><td>Calculated daily exposure 8.33 mg/kg bw/day (fictional).</td></tr>
<tr><td>7. Exposure to the substances</td><td>Systemic exposure dose calculated for each ingredient (Annex 1, fictional).</td></tr>
<tr><td>8. Toxicological profile of the substances</td><td>Margin of safety calculated where relevant (Annex 2, fictional).</td></tr>
<tr><td>9. Undesirable effects</td><td>None reported for the previous formula version (fictional).</td></tr>
<tr><td>10. Other information</td><td>Fragrance allergens labelled above threshold: linalool, limonene.</td></tr></table>
<h2>Part B — Cosmetic product safety assessment</h2>
<p><strong>1. Assessment conclusion.</strong> This is a fictional conclusion written for software testing. It is not an assessment of any real product.</p>
<p><strong>2. Labelled warnings and instructions of use.</strong> For external use only. Avoid contact with eyes.</p>
<p><strong>3. Reasoning.</strong> Fictional reasoning summary referring to Part A sections 1–10.</p>
<p><strong>4. Assessor's credentials and approval of Part B.</strong></p>
<div class="sig"><div class="script">Imogen Vale</div>Dr Imogen Vale (fictional safety assessor)<br>PhD Toxicology (fictional) · Assessor ref. FICT-0042<br>Signed digitally on 10 December 2026</div>`,
);

const DOCS = {
  'supplier-spec-shea.pdf': [
    'Product specification — Refined shea butter',
    'Supplier: Wren Valley Oils (fictional). Specification SPEC-SB-0042. Appearance: off-white solid. Peroxide value ≤ 5 meq O₂/kg. INCI: BUTYROSPERMUM PARKII (SHEA) BUTTER.',
  ],
  'gmp-statement.pdf': [
    'GMP statement — ISO 22716:2007',
    'Hedgerow & Thyme Botanicals Ltd (fictional) manufactures following the principles of ISO 22716:2007, with batch records, cleaning records and retained samples.',
  ],
  'stability-12-weeks.pdf': [
    'Stability study — 12 weeks',
    'Samples stored at 40 °C ± 2 °C and 25 °C ± 2 °C. Appearance, odour and texture assessed at weeks 0, 4, 8 and 12. Fictional results: no significant change.',
  ],
  'challenge-test.pdf': [
    'Microbiological challenge test',
    'Method: Ph. Eur. 5.1.3 (fictional run CT-FICT-112). Anhydrous product; fictional results recorded for software testing.',
  ],
  'packaging-compatibility.pdf': [
    'Packaging compatibility — aluminium tin',
    'Contact study, 12 weeks at 40 °C: no discolouration of the product or the lacquer (fictional).',
  ],
  'claims-consumer-study.pdf': [
    'Consumer perception study (n=32)',
    '32 fictional participants used the product nightly for 4 weeks. 87 % agreed that skin felt softer (fictional data).',
  ],
  'animal-testing-declarations.pdf': [
    'Supplier animal testing declarations',
    'Each ingredient supplier declares (fictionally) that no animal testing was carried out for cosmetic purposes.',
  ],
};

async function render(browser, html) {
  const p = await browser.newPage();
  await p.setContent(html, { waitUntil: 'load' });
  const pdf = await p.pdf({ format: 'A4', printBackground: true });
  await p.close();
  return Buffer.from(pdf);
}

/** Appends an incremental update with a signature field and a CMS detached signature. */
function sign(pdf, tmp) {
  const text = pdf.toString('latin1');
  const startxref = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)[1]);
  const size = Number(/\/Size (\d+)/.exec(text.slice(text.lastIndexOf('trailer')))[1]);
  const rootNo = Number(/\/Root (\d+) 0 R/.exec(text.slice(text.lastIndexOf('trailer')))[1]);
  const infoNo = Number(/\/Info (\d+) 0 R/.exec(text.slice(text.lastIndexOf('trailer')))[1]);
  const catStart = text.indexOf(`\n${rootNo} 0 obj`) + 1;
  const catDict = /<<([\s\S]*)>>\s*endobj/.exec(text.slice(catStart, text.indexOf('endobj', catStart) + 6))[1];
  const pageNo = Number(/(\d+) 0 obj\s*<<\/Type \/Page\b/.exec(text)[1]);

  const sigNo = size,
    widgetNo = size + 1,
    formNo = size + 2;
  const HEX = 16384;
  const placeholder = `<${'0'.repeat(HEX)}>`;
  const br = '[0 0000000000 0000000000 0000000000]';
  const objs = [
    [
      sigNo,
      `<</Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${br} /Contents ${placeholder} /M (D:20261210101500Z) /Name (Dr Imogen Vale - fictional) /Reason (Fictional sample CPSR for software testing) /Location (Exampleton)>>`,
    ],
    [
      widgetNo,
      `<</Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /V ${sigNo} 0 R /T (AssessorSignature) /F 132 /P ${pageNo} 0 R>>`,
    ],
    [formNo, `<</Fields [${widgetNo} 0 R] /SigFlags 3>>`],
    [rootNo, `<<${catDict}\n/AcroForm ${formNo} 0 R>>`],
  ];
  let out = text.endsWith('\n') ? '' : '\n';
  const offsets = {};
  let pos = pdf.length + out.length;
  for (const [no, body] of objs) {
    const chunk = `${no} 0 obj\n${body}\nendobj\n`;
    offsets[no] = pos;
    out += chunk;
    pos += Buffer.byteLength(chunk, 'latin1');
  }
  const xrefAt = pos;
  const entry = (o) => `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `xref\n${rootNo} 1\n${entry(offsets[rootNo])}${sigNo} 3\n${entry(offsets[sigNo])}${entry(offsets[widgetNo])}${entry(offsets[formNo])}`;
  out += `trailer\n<</Size ${size + 3} /Root ${rootNo} 0 R /Info ${infoNo} 0 R /Prev ${startxref}>>\nstartxref\n${xrefAt}\n%%EOF\n`;
  let file = Buffer.concat([pdf, Buffer.from(out, 'latin1')]);

  const a = file.indexOf(placeholder, pdf.length, 'latin1');
  const b = a + placeholder.length;
  const range = `[0 ${String(a).padStart(10, '0')} ${String(b).padStart(10, '0')} ${String(file.length - b).padStart(10, '0')}]`;
  const brAt = file.indexOf(br, pdf.length, 'latin1');
  file.write(range, brAt, 'latin1');

  const signed = Buffer.concat([file.subarray(0, a), file.subarray(b)]);
  writeFileSync(join(tmp, 'data.bin'), signed);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '3650',
      '-keyout',
      join(tmp, 'key.pem'),
      '-out',
      join(tmp, 'cert.pem'),
      '-subj',
      '/CN=Dr Imogen Vale (fictional test assessor)/O=Fictional Test Data/C=GB',
    ],
    { stdio: 'ignore' },
  );
  execFileSync(
    'openssl',
    [
      'cms',
      '-sign',
      '-binary',
      '-in',
      join(tmp, 'data.bin'),
      '-signer',
      join(tmp, 'cert.pem'),
      '-inkey',
      join(tmp, 'key.pem'),
      '-md',
      'sha256',
      '-outform',
      'DER',
      '-out',
      join(tmp, 'sig.der'),
    ],
    { stdio: 'ignore' },
  );
  const hex = readFileSync(join(tmp, 'sig.der')).toString('hex');
  if (hex.length > HEX) throw new Error('signature too large');
  file.write(hex.padEnd(HEX, '0'), a + 1, 'latin1');
  return file;
}

const tmp = mkdtempSync(join(tmpdir(), 'pif-fixtures-'));
const browser = await chromium.launch({ executablePath });
try {
  writeFileSync(join(here, 'sample-cpsr-signed.pdf'), sign(await render(browser, CPSR), tmp));
  mkdirSync(join(here, 'docs'), { recursive: true });
  for (const [file, [title, text]] of Object.entries(DOCS)) {
    writeFileSync(
      join(here, 'docs', file),
      await render(browser, page(`${title} (fictional)`, `<h1>${title}</h1><p>${text}</p>`)),
    );
  }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log('fixtures written');
