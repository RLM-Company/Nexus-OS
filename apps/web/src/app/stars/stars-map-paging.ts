export const STARS_MAP_PAGE_SIZE = 12;

/**
 * Stable paging for a large Stars team.
 *
 * The page follows the selected agent when it is not visible, but an explicit
 * page choice wins until the query or selection changes. This keeps scroll and
 * focus stable during normal reading, and prevents a large team from hiding
 * the selected agent after a search.
 */
export function starsMapPage({
  count,
  selectedIndex,
  offset
}: {
  count: number;
  selectedIndex: number;
  offset: number | null;
}): { first: number; last: number; page: number; pages: number } {
  if (count <= 0) return { first: 0, last: 0, page: 0, pages: 0 };
  const pages = Math.ceil(count / STARS_MAP_PAGE_SIZE);
  const selectedPage =
    selectedIndex < 0
      ? 0
      : Math.min(Math.floor(selectedIndex / STARS_MAP_PAGE_SIZE), pages - 1);
  const page =
    offset === null ? selectedPage : Math.min(Math.max(offset, 0), pages - 1);
  const first = page * STARS_MAP_PAGE_SIZE;
  return {
    first,
    last: Math.min(first + STARS_MAP_PAGE_SIZE, count),
    page,
    pages
  };
}
