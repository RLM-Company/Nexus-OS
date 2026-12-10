import { parseSiteProject, sitePageForPreview } from "./site-project";

/** Use the exact HTML stored in this revision, never the current editor state.
 * Broken structured documents stay inert text instead of becoming a fake page. */
export function siteHtmlForPreview(content: string): string | null {
  if (content.trimStart().startsWith("{")) {
    try {
      return sitePageForPreview(parseSiteProject(content));
    } catch {
      return null;
    }
  }
  return content.trim() ? content : null;
}
