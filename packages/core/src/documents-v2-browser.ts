// Browser-only entry. Do not re-export the server barrel or ingestion/crypto adapters.
export {
  formatTextRange,
  replaceStyledText,
  textBoundary,
  type StyledTextBlock
} from "./documents-v2-formatting.js";
export {
  paginateMeasured,
  type LayoutFragment,
  type LayoutUnit
} from "./documents-v2-pagination.js";
export { validateDocumentsV2 } from "./documents-v2.js";
export {
  applyDocumentSelectionProposal,
  type DocumentSelection,
  type DocumentSelectionProposal
} from "./documents-v2-generation.js";

export { findDocumentText, replaceDocumentMatches } from "./documents-v2-find.js";

export { combineDocumentReviews } from "./documents-v2-review-collection.js";
