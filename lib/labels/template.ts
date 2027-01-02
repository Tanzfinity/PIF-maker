/**
 * The label as markup, used unchanged for the preview on the page and for the PDF, so both show the same thing.
 * Every customer value is escaped (lib/pdf/html.ts). All sizes are in mm or relative to --fs, the text size that
 * fitLabel() sets. The text on the label is English (Great Britain) whatever the interface language is.
 */
import { h, multiline, raw, type Raw } from '@/lib/pdf/html';
import { checkLabel, figureHeight, ingredientList, type LabelInput } from './label';

export type LabelSize = { shape: 'rectangle' | 'round'; width: number; height: number };

const PAD = 2.5;
/** Height of Inter's figures is 0.727 em; 0.7 leaves a margin above the legal minimum. */
const FIGURE = 0.7;

const CSS = `
.lb{position:relative;box-sizing:border-box;overflow:hidden;background:#fff;color:#000;text-align:left;
  font-family:var(--label-font,'Inter PIF'),sans-serif;font-size:var(--fs,7pt);font-weight:400;font-style:normal;line-height:1.25;
  letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;hyphens:none;font-variant-ligatures:none;
  -webkit-text-size-adjust:none;text-size-adjust:none}
.lb :where(:not(svg,svg *)){all:unset;box-sizing:border-box}
.lb :where(div){display:block;overflow-wrap:anywhere}
.lb .in{position:absolute;inset:${PAD}mm;overflow:hidden}
.lb .col{display:flex;flex-direction:column;justify-content:space-between;gap:.5em}
.lb .wide{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.9fr);gap:${PAD * 1.6}mm}
.lb .wide>div{display:flex;flex-direction:column;justify-content:space-between;gap:.5em;min-width:0}
.lb .brand{font-weight:600}
.lb .name{font-size:1.75em;line-height:1.12;font-weight:700}
.lb b{font-weight:700}
.lb .t{margin-top:.4em}
.lb .row{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:.3em 1em}
.lb .net{font-weight:700;line-height:1.22;white-space:nowrap}
.lb .jar{display:inline-block;width:max(6.5mm,3.4em);height:max(7.5mm,3.9em);vertical-align:middle}
.lb .gap{display:inline-block;width:18mm;height:4mm;border:.15mm solid #000;vertical-align:middle}
.lb .rd{text-align:center}
.lb .rd :where(div){overflow-wrap:normal}
.lb .bt{white-space:nowrap}
.lb .rd .l,.lb .rd .r{width:50%;height:100%}
.lb .rd .l{float:left}.lb .rd .r{float:right}
.lb .rd .net,.lb .rd .jar,.lb .rd .bt{margin:0 .4em}
.lb .draft{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#000;opacity:.13;font-weight:700;pointer-events:none}
.lb .draft span{transform:rotate(-20deg)}`;

/** The open jar of Annex VII(2), drawn for this project, with the number of months. */
const jar = (
  months: number,
) => h`<svg class="jar" viewBox="0 0 65 75" role="img" aria-label="Use within ${months} months of opening">
<g fill="none" stroke="#000" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
<path d="M8 33h49v7H8zM11 40v24c0 4 3 7 7 7h29c4 0 7-3 7-7V40"/><path d="M12 22 54 7l3 8-42 15z"/></g>
<text x="32.5" y="62" text-anchor="middle" font-size="18" font-weight="700" fill="#000">${months}M</text></svg>`;

/** Keeps the two halves of a British postcode on one line. */
const postcode = (s: string) => s.replace(/\b([A-Z]{1,2}\d[A-Z\d]?) (\d[A-Z]{2})\b/g, '$1\u00a0$2');

/** Keeps the text inside a circle: the two floats cover everything outside it. */
function circle(size: number): Raw {
  const r = size / 2 - PAD;
  const points = Array.from({ length: 41 }, (_, i) => {
    const y = (2 * r * i) / 40;
    return [r - Math.sqrt(Math.max(0, r * r - (y - r) ** 2)), y];
  });
  const side = (left: boolean) => {
    const edge = left ? 0 : r;
    const line = points.map(([x, y]) => `${(left ? x : r - x).toFixed(2)}mm ${y.toFixed(2)}mm`);
    return `polygon(${edge}mm 0mm,${line.join(',')},${edge}mm ${2 * r}mm)`;
  };
  return raw(
    `<div class="l" style="shape-outside:${side(true)}"></div><div class="r" style="shape-outside:${side(false)}"></div>`,
  );
}

/** `finished`: the customer finished it in this state (lib/labels/finish.ts). Every other label is marked DRAFT. */
export function renderLabel(l: LabelInput, size: LabelSize, finished: boolean): string {
  const d = l.details;
  const draft = !finished || checkLabel(l).some((c) => !c.done);
  const list = d.ingredients_elsewhere ? [] : ingredientList(l.formula ?? [], d.allergens).items;
  const month = d.best_before.split('-').reverse().join('/');

  const head = h`<div>
    ${l.brand && h`<div class="brand">${l.brand}</div>`}
    <div class="name">${l.productName}</div>
    ${!d.function_clear && d.function_text && h`<div>${d.function_text}</div>`}</div>`;
  const text = h`<div>
    ${d.directions && h`<div><b>Directions:</b> ${multiline(d.directions)}</div>`}
    ${d.warnings && h`<div class="t"><b>Warnings:</b> ${multiline(d.warnings)}</div>`}
    ${list.length > 0 && h`<div class="t"><b>Ingredients:</b> ${list.join(', ')}</div>`}</div>`;
  const lines = l.person ? [l.person.name, ...(l.person.address ?? '').split(/\r?\n/)] : [];
  const tidy = lines.map((s) => postcode(s.trim().replace(/,$/, ''))).filter(Boolean);
  const address = tidy.length > 0 && h`<div>${tidy.join(', ')}</div>`;
  const origin = d.origin === 'imported' && d.origin_country && h`<div>Made in ${d.origin_country}</div>`;
  const best = d.durability === 'best_before' && month && h`<div>Best used before the end of: ${month}</div>`;
  const opened = d.durability === 'opened' && d.opened_months !== null && jar(d.opened_months);
  const batch =
    d.batch === 'printed' && d.batch_code
      ? h`<span class="bt">Batch: ${d.batch_code}</span>`
      : d.batch === 'space' && h`<span class="bt">Batch: <span class="gap"></span></span>`;
  const net =
    d.content_value !== null &&
    d.content_unit &&
    d.content_unit !== 'not_needed' &&
    h`<span class="net" style="font-size:max(1.5em,${(figureHeight(d.content_value, d.content_unit) / FIGURE).toFixed(2)}mm)">${d.content_value} ${d.content_unit}</span>`;

  const body =
    size.shape === 'round'
      ? h`<div class="in rd">${circle(size.width)}${head}<div class="t"></div>${text}<div class="t">${address}${origin}${best}</div><div class="t">${net}${opened}${batch}</div></div>`
      : size.width / size.height >= 1.8
        ? h`<div class="in wide"><div>${head}<div class="row">${net}${opened}</div></div><div>${text}<div>${address}${origin}${best}${batch}</div></div></div>`
        : h`<div class="in col">${head}${text}<div>${address}${origin}${best}<div class="row t">${net}${opened}${batch}</div></div></div>`;
  const mark =
    draft &&
    h`<div class="draft" style="font-size:${(Math.min(size.width, size.height * 1.6) / 4).toFixed(1)}mm"><span>DRAFT</span></div>`;
  return h`<style>${raw(CSS)}</style><div class="lb" lang="en-GB" style="width:${size.width}mm;height:${size.height}mm">${body}${mark}</div>`
    .html;
}
