/**
 * Reads the conformance-relevant facts of a PDF without changing it (Stage 3 tests):
 * document information, XMP identification, fonts, tag structure and links.
 */
import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFString,
} from '@cantoo/pdf-lib';

export type PdfFacts = {
  pages: number;
  info: Record<'Title' | 'Author' | 'Subject' | 'Creator' | 'Producer', string | null>;
  lang: string | null;
  displayDocTitle: boolean;
  marked: boolean;
  xmp: { title: string | null; pdfaPart: string | null; pdfaConformance: string | null; pdfuaPart: string | null };
  outputIntents: number;
  trailerId: boolean;
  fonts: { name: string; subtype: string; embedded: boolean }[];
  tags: Record<string, number>;
  listItemViolations: number;
  links: { page: number; contents: string | null; target: number | null; structParent: boolean }[];
  tabsS: boolean[];
};

const text = (o: PDFObject | undefined) =>
  o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFName ? o.decodeText() : null;

function streamText(s: PDFRawStream): string {
  const filter = s.dict.get(PDFName.of('Filter'));
  const raw = Buffer.from(s.contents);
  return (filter ? inflateSync(raw) : raw).toString('utf8');
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfFacts> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const look = (o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const infoDict = look(ctx.trailerInfo.Info) as PDFDict | undefined;
  const info = Object.fromEntries(
    (['Title', 'Author', 'Subject', 'Creator', 'Producer'] as const).map((k) => [
      k,
      text(infoDict?.get(PDFName.of(k))),
    ]),
  ) as PdfFacts['info'];

  const meta = look(doc.catalog.get(PDFName.of('Metadata')));
  const xml = meta instanceof PDFRawStream ? streamText(meta) : '';
  const pick = (re: RegExp) => xml.match(re)?.[1] ?? null;
  const xmp = {
    title: pick(/<dc:title>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/),
    pdfaPart: pick(/<pdfaid:part>(\d+)<\/pdfaid:part>/),
    pdfaConformance: pick(/<pdfaid:conformance>(\w+)<\/pdfaid:conformance>/),
    pdfuaPart: pick(/<pdfuaid:part>(\d+)<\/pdfuaid:part>/),
  };
  const intents = look(doc.catalog.get(PDFName.of('OutputIntents')));
  const viewer = look(doc.catalog.get(PDFName.of('ViewerPreferences')));
  const markInfo = look(doc.catalog.get(PDFName.of('MarkInfo')));

  const fonts: PdfFacts['fonts'] = [];
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || text(obj.get(PDFName.of('Type'))) !== 'Font') continue;
    const subtype = text(obj.get(PDFName.of('Subtype'))) ?? '';
    if (subtype === 'Type0' || subtype === 'Type3') {
      if (subtype === 'Type3')
        fonts.push({ name: text(obj.get(PDFName.of('Name'))) ?? 'Type3', subtype, embedded: true });
      continue; // a Type0 font is checked through its descendant CIDFont
    }
    const fd = look(obj.get(PDFName.of('FontDescriptor'))) as PDFDict | undefined;
    const embedded = !!fd && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => fd.has(PDFName.of(k)));
    fonts.push({ name: (text(obj.get(PDFName.of('BaseFont'))) ?? '').replace(/^[A-Z]{6}\+/, ''), subtype, embedded });
  }

  // Tag structure: element counts and list items whose kids are not Lbl/LBody.
  const tags: Record<string, number> = {};
  let listItemViolations = 0;
  const root = look(doc.catalog.get(PDFName.of('StructTreeRoot'))) as PDFDict | undefined;
  const kidsOf = (d: PDFDict) => {
    const k = look(d.get(PDFName.of('K')));
    return k instanceof PDFArray ? k.asArray() : k ? [k] : [];
  };
  const stack = root ? kidsOf(root) : [];
  const seen = new Set<string>();
  while (stack.length) {
    const ref = stack.pop()!;
    if (ref instanceof PDFRef) {
      if (seen.has(ref.toString())) continue;
      seen.add(ref.toString());
    }
    const el = look(ref);
    if (!(el instanceof PDFDict) || !el.has(PDFName.of('S'))) continue;
    const s = text(el.get(PDFName.of('S')))!;
    tags[s] = (tags[s] ?? 0) + 1;
    const kids = kidsOf(el);
    if (s === 'LI') {
      for (const k of kids) {
        const kd = look(k);
        const ks = kd instanceof PDFDict ? text(kd.get(PDFName.of('S'))) : null;
        if (!(ks === 'Lbl' || ks === 'LBody')) listItemViolations++;
      }
    }
    stack.push(...kids.filter((k) => !(k instanceof PDFNumber)));
  }

  const pages = doc.getPages();
  const pageIndex = (r: PDFObject | undefined) =>
    r instanceof PDFRef ? pages.findIndex((p) => p.ref.toString() === r.toString()) + 1 || null : null;
  const dests = look(doc.catalog.get(PDFName.of('Dests'))) as PDFDict | undefined;
  const links: PdfFacts['links'] = [];
  const tabsS: boolean[] = [];
  for (const [i, page] of pages.entries()) {
    const annots = look(page.node.get(PDFName.of('Annots')));
    const list = annots instanceof PDFArray ? annots.asArray() : [];
    if (list.length) tabsS.push(text(page.node.get(PDFName.of('Tabs'))) === 'S');
    for (const a of list) {
      const ad = look(a) as PDFDict;
      if (text(ad.get(PDFName.of('Subtype'))) !== 'Link') continue;
      let dest = look(ad.get(PDFName.of('Dest')));
      if (dest instanceof PDFName) dest = look(dests?.get(dest));
      if (dest instanceof PDFDict) dest = look(dest.get(PDFName.of('D')));
      links.push({
        page: i + 1,
        contents: text(ad.get(PDFName.of('Contents'))),
        target: dest instanceof PDFArray ? pageIndex(dest.get(0)) : null,
        structParent: ad.has(PDFName.of('StructParent')),
      });
    }
  }

  return {
    pages: pages.length,
    info,
    lang: text(doc.catalog.get(PDFName.of('Lang'))),
    displayDocTitle: viewer instanceof PDFDict && viewer.get(PDFName.of('DisplayDocTitle'))?.toString() === 'true',
    marked: markInfo instanceof PDFDict && markInfo.get(PDFName.of('Marked'))?.toString() === 'true',
    xmp,
    outputIntents: intents instanceof PDFArray ? intents.size() : 0,
    trailerId: !!ctx.trailerInfo.ID,
    fonts,
    tags,
    listItemViolations,
    links,
    tabsS,
  };
}
