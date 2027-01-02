/** Text sizes in points. Below SMALL the page advises a larger label; below MIN the text counts as not fitting. */
export const FIT = { max: 9, min: 5, small: 6 } as const;

/**
 * Sets the largest text size at which everything fits, and returns it, or null when even the smallest does not.
 * Runs in the browser for the preview and inside Chromium for the PDF, so it must not use anything outside itself.
 */
export function fitLabel(label: HTMLElement, max: number, min: number): number | null {
  const inner = label.querySelector<HTMLElement>('.in')!;
  const fits = (pt: number) => {
    label.style.setProperty('--fs', `${pt}pt`);
    const slack = 0.3;
    const box = inner.getBoundingClientRect();
    for (const e of inner.querySelectorAll('div,.jar,.gap'))
      if (e.getBoundingClientRect().bottom > box.bottom + slack) return false;
    // A round label: every line and symbol lies inside the circle. Otherwise: inside its own column, so that a long
    // amount cannot run into the text beside it.
    const round = inner.classList.contains('rd');
    const whole = label.getBoundingClientRect();
    const radius = whole.width / 2;
    for (const column of Array.from(inner.children)) {
      const col = column.getBoundingClientRect();
      const parts = Array.from(column.querySelectorAll('.jar,.gap'), (e) => e.getBoundingClientRect());
      const walk = document.createTreeWalker(column, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walk.nextNode()) {
        range.selectNodeContents(walk.currentNode);
        parts.push(...Array.from(range.getClientRects()));
      }
      for (const r of parts) {
        if (r.width === 0) continue;
        if (round) {
          for (const x of [r.left, r.right])
            for (const y of [r.top, r.bottom])
              if (Math.hypot(x - whole.left - radius, y - whole.top - radius) > radius) return false;
        } else if (r.right > col.right + slack || r.left < col.left - slack) return false;
      }
    }
    return true;
  };
  for (let pt = max; pt >= min; pt -= 0.25) if (fits(pt)) return pt;
  return null;
}
