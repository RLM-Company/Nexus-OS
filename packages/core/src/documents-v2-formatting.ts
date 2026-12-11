import type { DocumentInlineStyle, DocumentTextSpan, DocumentsV2Block } from "@cosmora/contracts";

export type StyledTextBlock = Extract<DocumentsV2Block, { kind: "paragraph" | "heading" }>;
const keys = ["bold", "italic", "underline", "color", "font_family", "font_pt"] as const;
const maxSpans = 1000;
function normalize(style: DocumentInlineStyle): DocumentInlineStyle {
  return Object.fromEntries(
    keys.flatMap((key) =>
      style[key] === undefined || style[key] === false ? [] : [[key, style[key]]]
    )
  );
}
function sameStyle(left: DocumentInlineStyle, right: DocumentInlineStyle) {
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}
export function textBoundary(text: string, offset: number): boolean {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return false;
  if (offset === 0 || offset === text.length) return true;
  const before = text.charCodeAt(offset - 1),
    after = text.charCodeAt(offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}
export function validTextSpans(text: string, spans: DocumentTextSpan[] = []): boolean {
  if (spans.length > maxSpans) return false;
  let end = 0;
  for (const span of spans) {
    if (
      span.start_utf16 < end ||
      span.end_utf16 <= span.start_utf16 ||
      !textBoundary(text, span.start_utf16) ||
      !textBoundary(text, span.end_utf16) ||
      !Object.keys(normalize(span.style)).length
    )
      return false;
    end = span.end_utf16;
  }
  return true;
}
function canonical(spans: DocumentTextSpan[]): DocumentTextSpan[] {
  const result: DocumentTextSpan[] = [];
  for (const span of spans.sort((a, b) => a.start_utf16 - b.start_utf16)) {
    const style = normalize(span.style);
    if (span.end_utf16 <= span.start_utf16 || !Object.keys(style).length) continue;
    const last = result.at(-1);
    if (last && last.end_utf16 === span.start_utf16 && sameStyle(last.style, style))
      last.end_utf16 = span.end_utf16;
    else result.push({ ...span, style });
  }
  if (result.length > maxSpans) throw Error("DOCUMENT_EDIT_SPAN_LIMIT");
  return result;
}
export function formatTextRange(
  block: StyledTextBlock,
  start: number,
  end: number,
  patch: DocumentInlineStyle | null
): StyledTextBlock {
  if (
    !validTextSpans(block.text, block.spans) ||
    !textBoundary(block.text, start) ||
    !textBoundary(block.text, end) ||
    start >= end
  )
    throw Error("DOCUMENT_EDIT_INVALID_RANGE");
  const spans = block.spans ?? [];
  const edges = [
    ...new Set([start, end, ...spans.flatMap((span) => [span.start_utf16, span.end_utf16])])
  ].sort((a, b) => a - b);
  const next: DocumentTextSpan[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i]!,
      b = edges[i + 1]!;
    const existing =
      spans.find((span) => span.start_utf16 <= a && span.end_utf16 >= b)?.style ?? {};
    const style =
      a >= start && b <= end ? (patch === null ? {} : { ...existing, ...patch }) : existing;
    next.push({ start_utf16: a, end_utf16: b, style });
  }
  return { ...block, spans: canonical(next) };
}
/** Rebase unchanged prefix/suffix. New text inherits a style only inside a single styled span. */
export function replaceStyledText(block: StyledTextBlock, text: string): StyledTextBlock {
  if (!text.isWellFormed() || !validTextSpans(block.text, block.spans))
    throw Error("DOCUMENT_EDIT_INVALID_RANGE");
  if (text === block.text) return block;
  let start = 0;
  while (start < Math.min(text.length, block.text.length) && text[start] === block.text[start])
    start++;
  while (!textBoundary(block.text, start) || !textBoundary(text, start)) start--;
  let tail = 0;
  while (
    tail < Math.min(text.length, block.text.length) - start &&
    text[text.length - tail - 1] === block.text[block.text.length - tail - 1]
  )
    tail++;
  while (
    !textBoundary(block.text, block.text.length - tail) ||
    !textBoundary(text, text.length - tail)
  )
    tail--;
  const oldEnd = block.text.length - tail,
    newEnd = text.length - tail,
    delta = newEnd - oldEnd;
  const next: DocumentTextSpan[] = [];
  for (const span of block.spans ?? []) {
    if (span.start_utf16 < start)
      next.push({ ...span, end_utf16: Math.min(start, span.end_utf16) });
    if (span.end_utf16 > oldEnd)
      next.push({
        ...span,
        start_utf16: Math.max(oldEnd, span.start_utf16) + delta,
        end_utf16: span.end_utf16 + delta
      });
    if (span.start_utf16 < start && span.end_utf16 > oldEnd && newEnd > start)
      next.push({ start_utf16: start, end_utf16: newEnd, style: span.style });
  }
  return { ...block, text, spans: canonical(next) };
}

/** Replace an explicit range without ambiguous prefix/suffix inference. */
export function replaceDocumentTextRange(
  block: StyledTextBlock,
  start: number,
  end: number,
  replacement: string
): StyledTextBlock {
  if (
    !validTextSpans(block.text, block.spans) ||
    !textBoundary(block.text, start) ||
    !textBoundary(block.text, end) ||
    start >= end ||
    !replacement.isWellFormed() ||
    replacement.includes(String.fromCharCode(0))
  )
    throw Error("DOCUMENT_EDIT_INVALID_RANGE");
  const text = block.text.slice(0, start) + replacement + block.text.slice(end);
  if (text.length > 100000) throw Error("DOCUMENT_EDIT_TEXT_LIMIT");
  const delta = replacement.length - (end - start);
  const next: DocumentTextSpan[] = [];
  for (const span of block.spans ?? []) {
    if (span.start_utf16 < start)
      next.push({ ...span, end_utf16: Math.min(start, span.end_utf16) });
    if (span.end_utf16 > end)
      next.push({
        ...span,
        start_utf16: Math.max(end, span.start_utf16) + delta,
        end_utf16: span.end_utf16 + delta
      });
    if (replacement.length && span.start_utf16 <= start && span.end_utf16 >= end)
      next.push({ start_utf16: start, end_utf16: start + replacement.length, style: span.style });
  }
  return { ...block, text, spans: canonical(next) };
}
