#!/usr/bin/env python3
"""
Stage 3 (D43/D44): gives every accepted character its own glyph in the bundled Inter faces.

Inter draws some pairs of characters with one shared glyph, e.g. U+03B9 GREEK SMALL LETTER IOTA
and U+0269 LATIN SMALL LETTER IOTA, or U+2019 RIGHT SINGLE QUOTATION MARK and U+02BC MODIFIER
LETTER APOSTROPHE. Chromium writes one Unicode value per glyph into the PDF text layer
(ToUnicode), so text copied or read aloud from the PDF could come out as the wrong character
(PDF/UA requires the text to map to the right Unicode). This script copies each shared glyph
for the second character of the pair: outlines and advance widths stay identical, only the
character-to-glyph map changes. The script is idempotent. Fonts are licensed under the SIL OFL
1.1 (no Reserved Font Name); the change is recorded in each font's version string.

  pip install fonttools brotli
  python3 scripts/fonts-unique-glyphs.py
  python3 scripts/writing-systems-data.py && node scripts/writing-systems-data.mjs
"""
import copy
import pathlib
from collections import defaultdict
from fontTools.ttLib import TTFont

# Characters that keep the original glyph: the ones customers actually type.
PREFERRED = {0x03B9, 0x2019, 0x201D, 0x0394, 0x03A9, *range(0x2460, 0x2469), 0x25B6, 0x25B7, 0x25C0, 0x25C1}
MARK = ' (PIF Studio: one glyph per character)'
root = pathlib.Path(__file__).resolve().parent.parent

for path in sorted((root / 'templates' / 'pif' / 'fonts').glob('Inter-*.woff2')):
    font = TTFont(str(path))
    best = font.getBestCmap()
    by_glyph = defaultdict(list)
    for cp, g in best.items():
        by_glyph[g].append(cp)
    order = list(font.getGlyphOrder())
    glyf, hmtx = font['glyf'], font['hmtx']
    added = 0
    for g, cps in sorted(by_glyph.items()):
        if len(cps) < 2:
            continue
        # The common character keeps the original glyph (with its kerning and features);
        # every other character of the group gets an identical copy.
        keep = min(cps, key=lambda c: (0 if c in PREFERRED else 1, c))
        for cp in cps:
            if cp == keep:
                continue
            new = f'{g}.u{cp:04X}'
            if new not in glyf:
                glyf[new] = copy.deepcopy(glyf[g])
                hmtx[new] = hmtx[g]
                order.append(new)
            for table in font['cmap'].tables:
                if table.isUnicode() and cp in table.cmap:
                    table.cmap[cp] = new
            added += 1
    font.setGlyphOrder(order)
    if added:
        for rec in font['name'].names:
            if rec.nameID == 5 and MARK not in rec.toUnicode():
                rec.string = rec.toUnicode() + MARK
        font.save(str(path))
    print(f'{path.name}: {added} characters now have their own glyph')
