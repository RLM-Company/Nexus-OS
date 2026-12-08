import { describe, expect, it } from "vitest";
import { STARS_MAP_PAGE_SIZE, starsMapPage } from "./stars-map-paging";

describe("Stars map paging", () => {
  it("returns an empty range for an empty team", () => {
    expect(starsMapPage({ count: 0, selectedIndex: -1, offset: null })).toEqual({
      first: 0,
      last: 0,
      page: 0,
      pages: 0
    });
  });

  it("starts at the page containing the selected agent", () => {
    const page = starsMapPage({ count: 40, selectedIndex: 25, offset: null });
    expect(page).toEqual({ first: 24, last: 36, page: 2, pages: 4 });
  });

  it("keeps an explicit page choice until a new query or selection resets it", () => {
    expect(starsMapPage({ count: 40, selectedIndex: 25, offset: 0 }).page).toBe(0);
    expect(starsMapPage({ count: 40, selectedIndex: 25, offset: 3 }).page).toBe(3);
  });

  it("clamps stale offsets after a query shrinks the team", () => {
    expect(starsMapPage({ count: 5, selectedIndex: -1, offset: 99 })).toEqual({
      first: 0,
      last: 5,
      page: 0,
      pages: 1
    });
  });

  it("never exposes a partial page beyond the last agent", () => {
    const page = starsMapPage({ count: 13, selectedIndex: 12, offset: null });
    expect(page.last).toBe(13);
    expect(page.pages).toBe(2);
    expect(STARS_MAP_PAGE_SIZE).toBe(12);
  });
});
