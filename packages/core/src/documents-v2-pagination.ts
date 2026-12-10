/** Measured, deterministic pagination; the renderer supplies actual geometry. */
export type LayoutUnit = {
  key: string;
  length: number;
  split: boolean;
  breakBefore?: boolean;
  boundary?: (offset: number) => boolean;
};
export type LayoutFragment = { key: string; start: number; end: number };
export type LayoutPage = { fragments: LayoutFragment[]; used: number; overflow: boolean };
export function paginateMeasured(
  units: LayoutUnit[],
  available: number,
  measure: (fragment: LayoutFragment) => number
): LayoutPage[] {
  if (!Number.isFinite(available) || available <= 0 || units.length > 2000)
    throw Error("LAYOUT_LIMIT");
  const pages: LayoutPage[] = [{ fragments: [], used: 0, overflow: false }];
  const current = () => pages.at(-1)!;
  const next = () => {
    if (pages.length >= 200) throw Error("LAYOUT_PAGE_LIMIT");
    pages.push({ fragments: [], used: 0, overflow: false });
  };
  let calls = 0;
  const height = (fragment: LayoutFragment) => {
    if (++calls > 20000) throw Error("LAYOUT_MEASURE_LIMIT");
    const result = measure(fragment);
    if (!Number.isFinite(result) || result < 0) throw Error("LAYOUT_INVALID_MEASUREMENT");
    return result;
  };
  const append = (fragment: LayoutFragment, size: number) => {
    const page = current();
    page.fragments.push(fragment);
    page.used += size;
    if (page.used > available + 0.1) page.overflow = true;
  };
  for (const unit of units) {
    if (!Number.isSafeInteger(unit.length) || unit.length < 0 || unit.length > 100000)
      throw Error("LAYOUT_LIMIT");
    if (unit.breakBefore) next();
    if (!unit.length) continue;
    let start = 0;
    while (start < unit.length) {
      const room = available - current().used;
      const full = { key: unit.key, start, end: unit.length };
      const fullHeight = height(full);
      if (fullHeight <= room + 0.1) {
        append(full, fullHeight);
        break;
      }
      if (!unit.split) {
        if (current().fragments.length) next();
        append(full, fullHeight);
        break;
      }
      let low = start + 1,
        high = unit.length,
        best = start,
        bestHeight = 0;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        let end = mid;
        while (end > start && unit.boundary && !unit.boundary(end)) end--;
        if (end === start) {
          low = mid + 1;
          continue;
        }
        const measured = height({ key: unit.key, start, end });
        if (measured <= room + 0.1) {
          best = end;
          bestHeight = measured;
          low = mid + 1;
        } else high = mid - 1;
      }
      if (best === start) {
        if (current().fragments.length) {
          next();
          continue;
        }
        // Never silently lose a too-large row or Unicode character.
        let end = start + 1;
        while (end < unit.length && unit.boundary && !unit.boundary(end)) end++;
        const fragment = { key: unit.key, start, end };
        append(fragment, height(fragment));
        start = end;
      } else {
        append({ key: unit.key, start, end: best }, bestHeight);
        start = best;
      }
      if (start < unit.length) next();
    }
  }
  return pages;
}
