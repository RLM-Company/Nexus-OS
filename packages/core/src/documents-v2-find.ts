import type { DocumentsV2 } from "@cosmora/contracts";
import { replaceDocumentTextRange, textBoundary } from "./documents-v2-formatting.js";

export type DocumentMatch = {
  block_id: string;
  block_index: number;
  start: number;
  end: number;
  protected: boolean;
};
const LIMIT = 1000;
export function findDocumentText(doc: DocumentsV2, query: string) {
  if (
    !query ||
    query.length > 500 ||
    !query.isWellFormed() ||
    query.includes(String.fromCharCode(0))
  )
    throw Error("DOCUMENT_EDIT_INVALID_QUERY");
  const cited = new Set(doc.citations.map((c) => c.block_id)),
    matches: DocumentMatch[] = [];
  for (let i = 0; i < doc.blocks.length; i++) {
    const block = doc.blocks[i]!;
    if (block.kind !== "paragraph" && block.kind !== "heading") continue;
    const locked = cited.has(block.id) || (doc.formatting_locked && Boolean(block.spans?.length));
    let offset = 0;
    for (;;) {
      const start = block.text.indexOf(query, offset);
      if (start < 0) break;
      const end = start + query.length;
      offset = end;
      if (!textBoundary(block.text, start) || !textBoundary(block.text, end)) continue;
      if (matches.length >= LIMIT) return { matches, truncated: true };
      matches.push({ block_id: block.id, block_index: i, start, end, protected: locked });
    }
  }
  return { matches, truncated: false };
}
export function replaceDocumentMatches(
  doc: DocumentsV2,
  query: string,
  replacement: string,
  only?: DocumentMatch
) {
  if (
    replacement.length > 10000 ||
    !replacement.isWellFormed() ||
    replacement.includes(String.fromCharCode(0))
  )
    throw Error("DOCUMENT_EDIT_INVALID_REPLACEMENT");
  const result = findDocumentText(doc, query);
  if (result.truncated && !only) throw Error("DOCUMENT_EDIT_MATCH_LIMIT");
  const matches = only
    ? result.matches.filter(
        (m) => m.block_id === only.block_id && m.start === only.start && m.end === only.end
      )
    : result.matches;
  if (only && matches.length !== 1) throw Error("DOCUMENT_EDIT_STALE");
  const groups = new Map<string, DocumentMatch[]>();
  for (const m of matches)
    if (!m.protected) {
      const group = groups.get(m.block_id) ?? [];
      group.push(m);
      groups.set(m.block_id, group);
    }
  let replaced = 0,
    added = 0;
  const blocks = doc.blocks.map((block) => {
    const group = groups.get(block.id);
    if (!group || (block.kind !== "heading" && block.kind !== "paragraph")) return block;
    added += Math.max(0, replacement.length - query.length) * group.length;
    if (
      added > 1000000 ||
      block.text.length + (replacement.length - query.length) * group.length > 100000
    )
      throw Error("DOCUMENT_EDIT_TEXT_LIMIT");
    let next = block;
    for (const match of [...group].reverse()) {
      next = replaceDocumentTextRange(next, match.start, match.end, replacement);
      replaced++;
    }
    return next;
  });
  return {
    document: replaced ? { ...doc, blocks } : doc,
    replaced,
    skipped: matches.filter((m) => m.protected).length
  };
}
