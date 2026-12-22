import { randomUUID } from "node:crypto";
import type { CanvasRevision } from "@cosmora/contracts/canvas-artifacts";
import {
  presentationSlideOverflow,
  type PresentationSlide
} from "@cosmora/contracts/presentation-package";
import { PresentationError } from "@cosmora/db";

/** Local, deterministic conversion. Neither interpret markup nor ask a model to rewrite quotes. */
export function canvasSlides(revision: Pick<CanvasRevision, "title" | "content" | "format">) {
  if (!["markdown", "text"].includes(revision.format) || !revision.content.trim())
    throw new PresentationError("INVALID_DECK");
  const normalized = revision.title.replace(/\s+/gu, " ").trim();
  const title = normalized
    .slice(0, 160)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd();
  const slides: PresentationSlide[] = [];
  let heading = title;
  let body = "";
  let headingPending = false;
  function flush() {
    if (!body && !headingPending) return;
    if (slides.length === 50) throw new PresentationError("LIMIT_EXCEEDED");
    if (!fits(body)) throw new PresentationError("LIMIT_EXCEEDED");
    slides.push({
      id: randomUUID(),
      layout: "content",
      title: heading,
      body,
      aside: "",
      notes: ""
    });
    headingPending = false;
    body = "";
  }
  function fits(value: string) {
    return !presentationSlideOverflow({
      id: "measure",
      layout: "content",
      title: heading,
      body: value,
      aside: "",
      notes: ""
    }).length;
  }
  // Prefer whole source lines. Split exceptional long lines at whitespace or a Unicode boundary.
  // A content slide accepts 14 lines of 90 UTF-16 code units; check every emitted slide too.
  const maxLine = 90 * 14;
  for (const line of revision.content.replace(/\r\n?/g, "\n").split("\n")) {
    const section = revision.format === "markdown" && /^#{1,6}[ \t]+(.+)$/.exec(line)?.[1]?.trim();
    if (section && section.length <= 160) {
      flush();
      heading = section;
      headingPending = true;
      continue;
    }
    if (!line.trim()) continue;
    const candidate = body ? body + "\n" + line : line;
    if (fits(candidate)) {
      body = candidate;
      continue;
    }
    if (body) flush();
    let rest = line;
    while (rest.length > maxLine) {
      const space = rest.lastIndexOf(" ", maxLine - 1);
      const end =
        space >= 0 ? space + 1 : /[\uD800-\uDBFF]/.test(rest[maxLine - 1]!) ? maxLine - 1 : maxLine;
      body = rest.slice(0, end);
      flush();
      rest = rest.slice(end);
    }
    body = rest;
  }
  flush();
  return { title, theme: "paper" as const, slides };
}
