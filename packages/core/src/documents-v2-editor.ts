import type { DocumentsV2 } from "@cosmora/contracts";
import { replaceStyledText } from "./documents-v2-formatting.js";
import { validateDocumentsV2 } from "./documents-v2.js";

const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Manual editor boundary. Existing evidence and asset bindings cannot be fabricated or rewritten. */
export function prepareManualDocumentEdit(
  current: DocumentsV2,
  candidate: DocumentsV2,
  verifyImage?: (assetId: string) => boolean
): Omit<DocumentsV2, "id" | "revision"> {
  if (current.id !== candidate.id || current.revision !== candidate.revision)
    throw Error("DOCUMENT_EDIT_STALE");
  if (
    current.format !== candidate.format ||
    !equal(current.template_ref, candidate.template_ref) ||
    !equal(current.citations, candidate.citations)
  )
    throw Error("DOCUMENT_EDIT_PROTECTED_METADATA");
  if (
    !candidate.title.trim() ||
    !candidate.title.isWellFormed() ||
    validateDocumentsV2(candidate).length
  )
    throw Error("DOCUMENT_EDIT_INVALID");
  const existing = new Map(current.blocks.map((block) => [block.id, block]));
  const proposed = new Map(candidate.blocks.map((block) => [block.id, block]));
  for (const citation of current.citations) {
    if (!equal(existing.get(citation.block_id), proposed.get(citation.block_id)))
      throw Error("DOCUMENT_EDIT_PROTECTED_CITATION");
  }
  for (const block of candidate.blocks) {
    if (block.kind === "image" && !equal(existing.get(block.id), block)) {
      if (!verifyImage?.(block.asset_id)) throw Error("DOCUMENT_EDIT_ASSET_UNVERIFIED");
      const old = existing.get(block.id);
      if (
        current.formatting_locked &&
        (old?.kind === "image"
          ? !equal(
              [old.width_percent, old.placement, old.wrap],
              [block.width_percent, block.placement, block.wrap]
            )
          : block.width_percent !== undefined ||
            block.placement !== undefined ||
            block.wrap !== undefined)
      )
        throw Error("DOCUMENT_EDIT_FORMAT_LOCKED");
    }
    const texts =
      block.kind === "paragraph" || block.kind === "heading"
        ? [block.text]
        : block.kind === "table"
          ? block.rows.flat()
          : block.kind === "image"
            ? [block.alt]
            : [];
    if (texts.some((text) => !text.isWellFormed() || text.includes(String.fromCharCode(0))))
      throw Error("DOCUMENT_EDIT_INVALID");
  }
  if (current.formatting_locked) {
    if (
      !candidate.formatting_locked ||
      !equal(current.page_layout, candidate.page_layout) ||
      !equal(current.default_style, candidate.default_style) ||
      !equal(current.page_chrome, candidate.page_chrome) ||
      !equal(current.styles, candidate.styles) ||
      candidate.blocks.some((block) => {
        const old = existing.get(block.id);
        if (block.style_id !== old?.style_id) return true;
        if (
          block.kind === "paragraph" &&
          block.list_kind !== (old?.kind === "paragraph" ? old.list_kind : undefined)
        )
          return true;
        if (block.kind !== "paragraph" && block.kind !== "heading") return false;
        const expected =
          old && (old.kind === "paragraph" || old.kind === "heading")
            ? (replaceStyledText(old, block.text).spans ?? [])
            : [];
        return !equal(block.spans ?? [], expected);
      })
    )
      throw Error("DOCUMENT_EDIT_FORMAT_LOCKED");
  }
  const { id, revision, ...draft } = structuredClone(candidate);
  void id;
  void revision;
  return draft;
}
