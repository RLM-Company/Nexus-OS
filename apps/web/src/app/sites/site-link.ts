/** Resolve a relative reference inside the flat export. Never pass a URL to the iframe. */
export function siteLink(raw: string, current: string) {
  const target = raw.trim();
  if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(target)) return null;
  const hash = target.indexOf("#");
  const path = (hash < 0 ? target : target.slice(0, hash)).split("?")[0]!.replace(/^\.\//, "");
  try {
    const fragment = hash < 0 ? "" : decodeURIComponent(target.slice(hash + 1));
    return { path: path || current, fragment };
  } catch {
    return null;
  }
}
