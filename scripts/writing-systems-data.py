#!/usr/bin/env python3
"""
D44 (Milestone 6 Stage 3): writes the code points every bundled Inter face can draw to
scripts/writing-systems-cmap.json. scripts/writing-systems-data.mjs then keeps those in the Latin,
Greek, Cyrillic, Common or Inherited script and writes lib/validation/writing-systems-data.ts.

Run after changing a font in templates/pif/fonts (needs: pip install fonttools brotli):
  python3 scripts/writing-systems-data.py && node scripts/writing-systems-data.mjs
The PDF tests then render every accepted character and check that only Inter is used.
"""
import json
import pathlib
from fontTools.ttLib import TTFont

root = pathlib.Path(__file__).resolve().parent.parent
fonts = sorted((root / 'templates' / 'pif' / 'fonts').glob('Inter-*.woff2'))
common = None
for f in fonts:
    cmap = set(TTFont(str(f)).getBestCmap().keys())
    common = cmap if common is None else common & cmap
out = root / 'scripts' / 'writing-systems-cmap.json'
out.write_text(json.dumps({'fonts': [f.name for f in fonts], 'codePoints': sorted(common)}) + '\n')
print(f'{len(common)} code points common to {len(fonts)} faces -> {out.relative_to(root)}')
