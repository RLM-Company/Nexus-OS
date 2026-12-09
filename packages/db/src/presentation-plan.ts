import { createHash } from "node:crypto";
import type { PresentationManifest } from "./presentation-manifest-store.js";

export type PlannedSlide = {
  slide_id: string;
  title: string;
  body: string;
  notes: string;
  direction: string;
};

export const PLAN_BODY_LIMIT = 700;

/** Excludes the selected render receipts, not the content that authorizes them. */
export function presentationContentKey(manifest: PresentationManifest): string {
  const { slides, ...rest } = manifest;
  return createHash("sha256")
    .update(
      JSON.stringify([rest, slides.map(({ slide_id, direction }) => ({ slide_id, direction }))])
    )
    .digest("hex");
}
export function parsePresentationPlan(
  input: unknown,
  ids: readonly string[],
  source?: string
): PlannedSlide[] {
  const fail = (): never => {
    throw Error("INVALID_PRESENTATION_PLAN");
  };
  if (!Array.isArray(input) || input.length !== ids.length || !ids.length || ids.length > 50)
    return fail();
  const read = (value: unknown, max: number, required = false): string => {
    if (
      typeof value !== "string" ||
      value.length > max ||
      (required && !value.trim()) ||
      Array.from(value).some((c) => {
        const n = c.charCodeAt(0);
        return (
          (n < 32 && ![9, 10, 13].includes(n)) ||
          n === 127 ||
          n === 0xfffe ||
          n === 0xffff ||
          (n >= 0xd800 && n <= 0xdfff && c.length === 1)
        );
      })
    )
      return fail();
    return value;
  };
  const result = input.map((raw: unknown, i: number): PlannedSlide => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail();
    const row = raw as Record<string, unknown>;
    if (Object.keys(row).length !== 5 || row.slide_id !== ids[i]) return fail();
    return {
      slide_id: ids[i]!,
      title: read(row.title, 100, true),
      body: read(row.body, PLAN_BODY_LIMIT),
      notes: read(row.notes, 1000),
      direction: read(row.direction, 400, true)
    };
  });
  if (source !== undefined && result.map((slide) => slide.body).join("") !== source) return fail();
  return result;
}

/** Exact partition; never silently truncate the source or split a surrogate pair. */
export function partitionPresentationSource(source: string, count: number): string[] {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 50 ||
    source.length > count * PLAN_BODY_LIMIT
  )
    throw Error("SOURCE_REQUIRES_MORE_SLIDES");
  const parts: string[] = [];
  let remaining = source;
  for (let i = 0; i < count; i++) {
    const slots = count - i;
    if (slots === 1) {
      parts.push(remaining);
      break;
    }
    const min = Math.max(0, remaining.length - (slots - 1) * PLAN_BODY_LIMIT);
    let at = Math.min(PLAN_BODY_LIMIT, Math.ceil(remaining.length / slots));
    const space = remaining.lastIndexOf(" ", at - 1) + 1;
    const newline = remaining.lastIndexOf("\n", at - 1) + 1;
    const boundary = Math.max(space, newline);
    if (boundary >= Math.max(min, Math.floor(at * 0.6))) at = boundary;
    at = Math.max(min, at);
    const prev = remaining.charCodeAt(at - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) at++;
    if (at > PLAN_BODY_LIMIT) throw Error("SOURCE_REQUIRES_MORE_SLIDES");
    parts.push(remaining.slice(0, at));
    remaining = remaining.slice(at);
  }
  if (parts.some((part) => part.length > PLAN_BODY_LIMIT) || parts.join("") !== source)
    throw Error("SOURCE_REQUIRES_MORE_SLIDES");
  return parts;
}
