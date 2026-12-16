/**
 * PDF/A-2b and PDF/UA-1 post-processing (Milestone 6 Stage 3, D43). Runs inside the render job on
 * Chromium's tagged output, before the PDF is verified, hashed and stored. It never re-renders and
 * never changes the visible content or the reading order; it only adds what Chromium leaves out:
 *
 *   - page furniture (the footer, rules, backgrounds) that is not part of the tag tree is marked as
 *     an Artifact, so every piece of content is either tagged or an artifact (PDF/UA-1 7.1);
 *   - list items get an LBody, as PDF/UA requires (Chromium puts the content directly in LI);
 *   - non-standard structure types (Chromium's `Strong`, `Em`) get a RoleMap entry;
 *   - link annotations get the print flag (PDF/A) and a description (PDF/UA), and pages that carry
 *     annotations get a structure tab order;
 *   - XMP metadata matching the document information dictionary, with the PDF/A-2b and PDF/UA-1
 *     identification; an sRGB OutputIntent (PDF/A); and a trailer file identifier.
 *
 * Conformance is established only by validation (veraPDF in CI, tests/integration/pdf/conformance
 * .test.ts), never by this code alone. Customer originals (CPSRs and every upload) never pass through
 * here: they are never embedded in, converted to or merged with the generated PDF.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFObject,
} from '@cantoo/pdf-lib';
import { deflateSync } from 'node:zlib';

export const CONFORMANCE_VERSION = 'pif-conformance-v1';

export type ConformanceInput = {
  title: string;
  author: string;
  subject?: string;
  /** ISO timestamp used for the document dates (the generation time). */
  createdAt: string;
  lang?: string;
};

/* ----------------------------------------------------------------------------------------------
 * Content streams: a small tokenizer that keeps every operator's original bytes.
 * --------------------------------------------------------------------------------------------- */

type Op = { op: string; raw: string; operands: string[] };

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

/** Splits a decoded content stream (latin1) into operators with their operands, exactly as written. */
export function tokenizeContent(src: string): Op[] {
  const ops: Op[] = [];
  let operands: string[] = [];
  let start = -1;
  let i = 0;
  const n = src.length;
  const code = (k: number) => src.charCodeAt(k);
  const mark = () => {
    if (start < 0) start = i;
  };
  while (i < n) {
    const c = code(i);
    if (WS.has(c)) {
      i++;
      continue;
    }
    if (c === 0x25 /* % */) {
      while (i < n && code(i) !== 0x0a && code(i) !== 0x0d) i++;
      continue;
    }
    mark();
    const t0 = i;
    if (c === 0x28 /* ( */) {
      let depth = 0;
      for (; i < n; i++) {
        const d = code(i);
        if (d === 0x5c /* \ */) {
          i++;
          continue;
        }
        if (d === 0x28) depth++;
        else if (d === 0x29 && --depth === 0) {
          i++;
          break;
        }
      }
      operands.push(src.slice(t0, i));
      continue;
    }
    if (c === 0x3c /* < */) {
      if (code(i + 1) === 0x3c) {
        // Dictionary: scan to the matching >> (strings inside are skipped).
        let depth = 0;
        while (i < n) {
          if (code(i) === 0x3c && code(i + 1) === 0x3c) {
            depth++;
            i += 2;
          } else if (code(i) === 0x3e && code(i + 1) === 0x3e) {
            depth--;
            i += 2;
            if (depth === 0) break;
          } else if (code(i) === 0x28) {
            let sd = 0;
            for (; i < n; i++) {
              const d = code(i);
              if (d === 0x5c) {
                i++;
                continue;
              }
              if (d === 0x28) sd++;
              else if (d === 0x29 && --sd === 0) {
                i++;
                break;
              }
            }
          } else i++;
        }
      } else {
        while (i < n && code(i) !== 0x3e) i++;
        i++;
      }
      operands.push(src.slice(t0, i));
      continue;
    }
    if (c === 0x5b /* [ */) {
      let depth = 0;
      while (i < n) {
        const d = code(i);
        if (d === 0x28) {
          let sd = 0;
          for (; i < n; i++) {
            const e = code(i);
            if (e === 0x5c) {
              i++;
              continue;
            }
            if (e === 0x28) sd++;
            else if (e === 0x29 && --sd === 0) {
              i++;
              break;
            }
          }
          continue;
        }
        if (d === 0x5b) depth++;
        if (d === 0x5d && --depth === 0) {
          i++;
          break;
        }
        i++;
      }
      operands.push(src.slice(t0, i));
      continue;
    }
    if (c === 0x2f /* / */) {
      i++;
      while (i < n && !WS.has(code(i)) && !DELIM.has(code(i))) i++;
      operands.push(src.slice(t0, i));
      continue;
    }
    // Number or operator.
    while (i < n && !WS.has(code(i)) && !DELIM.has(code(i))) i++;
    const word = src.slice(t0, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      operands.push(word);
      continue;
    }
    if (word === 'BI') continue; // the inline image is one operation, BI … ID … EI
    if (word === 'ID') {
      // Inline image data: binary up to whitespace + EI + whitespace.
      i++;
      while (i < n && !(WS.has(code(i - 1)) && src.startsWith('EI', i) && (i + 2 >= n || WS.has(code(i + 2))))) i++;
      i += 2;
      ops.push({ op: 'BI…EI', raw: src.slice(start, i), operands });
    } else {
      ops.push({ op: word, raw: src.slice(start, i), operands });
    }
    operands = [];
    start = -1;
  }
  return ops;
}

/** Operators that put marks on the page. */
const MARKING = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's', 'Tj', 'TJ', "'", '"', 'Do', 'sh', 'BI…EI']);
/** Operators that open or close a scope; an artifact sequence is never split across them. */
const BOUNDARY = new Set(['q', 'Q', 'BT', 'ET', 'BDC', 'BMC', 'EMC']);

/**
 * Wraps every run of marking operators that lies outside any marked-content sequence in
 * `/Artifact BMC … EMC`. Tagged content (inside BDC/EMC) is left byte-identical. Runs never cross a
 * q/Q, BT/ET or marked-content boundary, so nesting stays valid.
 */
export function markUntaggedAsArtifact(src: string): { content: string; wrapped: number } {
  const ops = tokenizeContent(src);
  const out: string[] = [];
  let depth = 0;
  let run: Op[] = [];
  let wrapped = 0;
  const flush = () => {
    if (!run.length) return;
    if (run.some((o) => MARKING.has(o.op))) {
      out.push('/Artifact BMC', ...run.map((o) => o.raw), 'EMC');
      wrapped++;
    } else out.push(...run.map((o) => o.raw));
    run = [];
  };
  for (const o of ops) {
    if (depth === 0 && !BOUNDARY.has(o.op)) {
      run.push(o);
      continue;
    }
    if (depth === 0) flush();
    if (o.op === 'BDC' || o.op === 'BMC') depth++;
    else if (o.op === 'EMC') depth = Math.max(0, depth - 1);
    out.push(o.raw);
  }
  flush();
  return { content: `${out.join('\n')}\n`, wrapped };
}

/* ----------------------------------------------------------------------------------------------
 * Structure tree.
 * --------------------------------------------------------------------------------------------- */

/** Standard structure types of ISO 32000-1 14.8.4. */
const STANDARD_TYPES = new Set(
  (
    'Document Part Art Sect Div BlockQuote Caption TOC TOCI Index NonStruct Private P H H1 H2 H3 H4 H5 H6 ' +
    'L LI Lbl LBody Table TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot ' +
    'Ruby RB RT RP Warichu WT WP Figure Formula Form'
  ).split(' '),
);
const ROLE_FOR: Record<string, string> = { Strong: 'Span', Em: 'Span', Mark: 'Span', Sub: 'Span', Sup: 'Span' };

function nameOf(o: PDFObject | undefined): string | undefined {
  return o instanceof PDFName ? o.decodeText() : undefined;
}

function fixStructTree(doc: PDFDocument) {
  const ctx = doc.context;
  const root = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (!root) throw new Error('the PDF has no structure tree');
  const parentTree = root.lookupMaybe(PDFName.of('ParentTree'), PDFDict);

  const nonStandard = new Set<string>();
  const items: { ref: PDFRef; dict: PDFDict }[] = [];
  const seen = new Set<string>();
  const walk = (o: PDFObject | undefined) => {
    if (o instanceof PDFArray) {
      o.asArray().forEach(walk);
      return;
    }
    if (!(o instanceof PDFRef)) return;
    if (seen.has(o.toString())) return;
    seen.add(o.toString());
    const d = ctx.lookup(o);
    if (!(d instanceof PDFDict)) return;
    const t = nameOf(d.get(PDFName.of('S')));
    if (!t) return;
    if (!STANDARD_TYPES.has(t)) nonStandard.add(t);
    items.push({ ref: o, dict: d });
    walk(d.get(PDFName.of('K')));
  };
  walk(root.get(PDFName.of('K')));

  // RoleMap for non-standard types.
  if (nonStandard.size) {
    const roleMap = root.lookupMaybe(PDFName.of('RoleMap'), PDFDict) ?? ctx.obj({});
    for (const t of nonStandard) roleMap.set(PDFName.of(t), PDFName.of(ROLE_FOR[t] ?? 'Span'));
    root.set(PDFName.of('RoleMap'), roleMap);
  }

  // LI → LI/LBody: move the item's content into a new LBody.
  const replaced = new Map<string, PDFRef>();
  for (const { ref, dict } of items) {
    if (nameOf(dict.get(PDFName.of('S'))) !== 'LI') continue;
    const k = dict.get(PDFName.of('K'));
    const kids = k instanceof PDFArray ? k.asArray() : k ? [k] : [];
    const isPart = (x: PDFObject) => {
      const d = x instanceof PDFRef ? ctx.lookup(x) : undefined;
      const t = d instanceof PDFDict ? nameOf(d.get(PDFName.of('S'))) : undefined;
      return t === 'Lbl' || t === 'LBody';
    };
    if (!kids.length || kids.every(isPart)) continue;
    const body = ctx.obj({ Type: 'StructElem', S: 'LBody', P: ref });
    body.set(PDFName.of('K'), ctx.obj(kids));
    const pg = dict.get(PDFName.of('Pg'));
    if (pg) body.set(PDFName.of('Pg'), pg);
    const bodyRef = ctx.register(body);
    for (const x of kids) {
      const d = x instanceof PDFRef ? ctx.lookup(x) : undefined;
      if (d instanceof PDFDict && d.has(PDFName.of('S'))) d.set(PDFName.of('P'), bodyRef);
    }
    dict.set(PDFName.of('K'), ctx.obj([bodyRef]));
    replaced.set(ref.toString(), bodyRef);
  }

  // The parent tree maps marked content and annotations to their structure element.
  if (parentTree && replaced.size) {
    const fixNums = (tree: PDFDict) => {
      const nums = tree.lookupMaybe(PDFName.of('Nums'), PDFArray);
      if (nums) {
        for (let i = 1; i < nums.size(); i += 2) {
          const v = nums.get(i);
          const target = v instanceof PDFRef ? ctx.lookup(v) : v;
          if (target instanceof PDFArray) {
            for (let j = 0; j < target.size(); j++) {
              const e = target.get(j);
              const r = e instanceof PDFRef ? replaced.get(e.toString()) : undefined;
              if (r) target.set(j, r);
            }
          } else if (v instanceof PDFRef) {
            const r = replaced.get(v.toString());
            // A direct entry is an annotation's or XObject's parent element.
            if (r && !(target instanceof PDFArray)) nums.set(i, r);
          }
        }
      }
      const kids = tree.lookupMaybe(PDFName.of('Kids'), PDFArray);
      kids?.asArray().forEach((x) => {
        const d = ctx.lookup(x);
        if (d instanceof PDFDict) fixNums(d);
      });
    };
    fixNums(parentTree);
  }
  return { nonStandard: [...nonStandard], listBodies: replaced.size };
}

/* ----------------------------------------------------------------------------------------------
 * Metadata.
 * --------------------------------------------------------------------------------------------- */

const xmlEsc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** ISO time without milliseconds, in UTC (Z): the same instant as the Info dictionary dates. */
const xmpDate = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function buildXmp(m: {
  title: string;
  author: string;
  subject?: string;
  producer: string;
  creatorTool: string;
  date: Date;
  documentId: string;
}) {
  const date = xmpDate(m.date);
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
    xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
    xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/"
    xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/"
    xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#"
    xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
   <dc:format>application/pdf</dc:format>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(m.title)}</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>${xmlEsc(m.author)}</rdf:li></rdf:Seq></dc:creator>${
     m.subject
       ? `
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(m.subject)}</rdf:li></rdf:Alt></dc:description>`
       : ''
   }
   <xmp:CreateDate>${date}</xmp:CreateDate>
   <xmp:ModifyDate>${date}</xmp:ModifyDate>
   <xmp:MetadataDate>${date}</xmp:MetadataDate>
   <xmp:CreatorTool>${xmlEsc(m.creatorTool)}</xmp:CreatorTool>
   <pdf:Producer>${xmlEsc(m.producer)}</pdf:Producer>
   <xmpMM:DocumentID>uuid:${m.documentId}</xmpMM:DocumentID>
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <pdfuaid:part>1</pdfuaid:part>
   <pdfaExtension:schemas>
    <rdf:Bag>
     <rdf:li rdf:parseType="Resource">
      <pdfaSchema:schema>PDF/UA Universal Accessibility Schema</pdfaSchema:schema>
      <pdfaSchema:namespaceURI>http://www.aiim.org/pdfua/ns/id/</pdfaSchema:namespaceURI>
      <pdfaSchema:prefix>pdfuaid</pdfaSchema:prefix>
      <pdfaSchema:property>
       <rdf:Seq>
        <rdf:li rdf:parseType="Resource">
         <pdfaProperty:name>part</pdfaProperty:name>
         <pdfaProperty:valueType>Integer</pdfaProperty:valueType>
         <pdfaProperty:category>internal</pdfaProperty:category>
         <pdfaProperty:description>Indicates, which part of ISO 14289 standard is followed</pdfaProperty:description>
        </rdf:li>
       </rdf:Seq>
      </pdfaSchema:property>
     </rdf:li>
    </rdf:Bag>
   </pdfaExtension:schemas>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

const pdfText = (o: PDFObject | undefined) =>
  o instanceof PDFHexString || o instanceof PDFString ? o.decodeText() : undefined;

/* ----------------------------------------------------------------------------------------------
 * Entry point.
 * --------------------------------------------------------------------------------------------- */

export type ConformanceReport = {
  version: string;
  artifactRuns: number;
  listBodies: number;
  roleMapped: string[];
  links: number;
};

export async function applyConformance(
  bytes: Uint8Array,
  input: ConformanceInput,
): Promise<{ bytes: Uint8Array; report: ConformanceReport }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;

  // 1. Untagged page content becomes artifacts.
  let artifactRuns = 0;
  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of('Contents'));
    const resolved = contents ? ctx.lookup(contents) : undefined;
    const refs = resolved instanceof PDFArray ? resolved.asArray() : contents instanceof PDFRef ? [contents] : [];
    const parts = refs.map((r) => {
      const s = ctx.lookup(r);
      if (!(s instanceof PDFRawStream)) throw new Error('unexpected content stream');
      return Buffer.from(decodePDFRawStream(s).decode()).toString('latin1');
    });
    // Streams of one page form a single sequence; join them so no run is split across streams.
    const { content, wrapped } = markUntaggedAsArtifact(parts.join('\n'));
    artifactRuns += wrapped;
    const data = deflateSync(Buffer.from(content, 'latin1'));
    const raw = PDFRawStream.of(ctx.obj({ Filter: 'FlateDecode', Length: data.length }), data);
    page.node.set(PDFName.of('Contents'), ctx.register(raw));
  }

  // 2. Structure tree: list bodies and role map.
  const st = fixStructTree(doc);

  // 3. Link annotations: print flag (PDF/A 6.3.2), description (PDF/UA 7.18.5); tab order (7.18.3).
  let links = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots?.size()) continue;
    page.node.set(PDFName.of('Tabs'), PDFName.of('S'));
    for (const a of annots.asArray()) {
      const d = ctx.lookup(a);
      if (!(d instanceof PDFDict) || nameOf(d.get(PDFName.of('Subtype'))) !== 'Link') continue;
      links++;
      d.set(PDFName.of('F'), PDFNumber.of(4));
      if (!d.has(PDFName.of('Contents'))) {
        d.set(PDFName.of('Contents'), PDFHexString.fromText(linkDescription(doc, d)));
      }
    }
  }

  // 4. Document information, XMP, language, title display.
  const info = ctx.lookup(ctx.trailerInfo.Info);
  const existingTitle = info instanceof PDFDict ? pdfText(info.get(PDFName.of('Title'))) : undefined;
  const title = input.title || existingTitle || 'Product Information File';
  const date = new Date(input.createdAt);
  const producer = `PIF Studio ${CONFORMANCE_VERSION} (${(info instanceof PDFDict && pdfText(info.get(PDFName.of('Producer')))) || 'Skia/PDF'})`;
  const creatorTool = 'PIF Studio';
  doc.setTitle(title, { showInWindowTitleBar: true });
  doc.setAuthor(input.author);
  if (input.subject) doc.setSubject(input.subject);
  doc.setCreator(creatorTool);
  doc.setProducer(producer);
  doc.setCreationDate(date);
  doc.setModificationDate(date);
  if (input.lang) doc.catalog.set(PDFName.of('Lang'), PDFString.of(input.lang));
  const mark = doc.catalog.lookupMaybe(PDFName.of('MarkInfo'), PDFDict) ?? ctx.obj({});
  mark.set(PDFName.of('Marked'), ctx.obj(true));
  doc.catalog.set(PDFName.of('MarkInfo'), mark);

  const idHex = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const documentId = `${idHex.slice(0, 8)}-${idHex.slice(8, 12)}-${idHex.slice(12, 16)}-${idHex.slice(16, 20)}-${idHex.slice(20, 32)}`;
  const xmp = new TextEncoder().encode(
    buildXmp({ title, author: input.author, subject: input.subject, producer, creatorTool, date, documentId }),
  );
  const meta = PDFRawStream.of(ctx.obj({ Type: 'Metadata', Subtype: 'XML', Length: xmp.length }), xmp);
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(meta));

  // 5. sRGB OutputIntent (PDF/A): the document's DeviceRGB colours are sRGB.
  const icc = readFileSync(join(process.cwd(), 'templates', 'pif', 'icc', 'sRGB-v2-micro.icc'));
  const iccStream = PDFRawStream.of(ctx.obj({ N: 3, Length: icc.length }), new Uint8Array(icc));
  const intent = ctx.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'),
    DestOutputProfile: ctx.register(iccStream),
  });
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([intent]));

  // 6. File identifier (derived from the input, so the same input gives the same identifier).
  const id = PDFHexString.of(idHex);
  ctx.trailerInfo.ID = ctx.obj([id, id]);

  const out = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  return {
    bytes: out,
    report: {
      version: CONFORMANCE_VERSION,
      artifactRuns,
      listBodies: st.listBodies,
      roleMapped: st.nonStandard,
      links,
    },
  };
}

/** "Go to page N": the destination page of an internal link, for its description. */
function linkDescription(doc: PDFDocument, annot: PDFDict): string {
  const ctx = doc.context;
  let dest: PDFObject | undefined = annot.get(PDFName.of('Dest'));
  if (dest instanceof PDFRef) dest = ctx.lookup(dest);
  if (dest instanceof PDFName) {
    const dests = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
    dest = dests?.get(dest);
    if (dest instanceof PDFRef) dest = ctx.lookup(dest);
    if (dest instanceof PDFDict) dest = dest.get(PDFName.of('D'));
  }
  const target = dest instanceof PDFArray ? dest.get(0) : undefined;
  if (target instanceof PDFRef) {
    const index = doc.getPages().findIndex((p) => p.ref.toString() === target.toString());
    if (index >= 0) return `Go to page ${index + 1}`;
  }
  return 'Link to a section of this document';
}
