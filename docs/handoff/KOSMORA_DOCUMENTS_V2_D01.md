# Documents 2.0 — D01 foundation

Two lanes: editable Document Studio and read-only source Document Intelligence. Never mutate the original source through generated document edits. D01 introduces versioned structured content, stable block IDs, layout/style metadata, citations bound to a source revision, exact UTF-16 ranges, and explicit physical-page coverage. Existing library and Office routes stay unchanged.

## Extended acceptance plan

- D02: tenant-scoped immutable revisions, optimistic concurrency, resumable checkpoints and recovery.
- D03: streaming/chunked uploads and ingestion, per-page extraction/OCR, quotas, deduplication, source hashes and original page mapping.
- D04–D08: templates, generation, editor, formatting enforcement, reviewable block-level diffs.
- D09: exact and hybrid retrieval, exhaustive batch analysis distinct from top-k search, cross-document references, contradiction detection, independent evidence verification. Untrusted source text is data, never agent instructions. Do not send sensitive source content to external models without policy authorization.
- D10–D15: references, rich content, critic, editable DOCX/text PDF exports, academic/business modes and integrations.
- D16: real integration and scale tests (5000-page synthetic document, late-page quote, unreadable OCR, restart, source revision mismatch, cross-section conflicts, budget/cancellation). 5000 pages is a target, not a supported current limit.

Each finding records severity, rationale, evidence anchors, uncertainty and coverage. Legal findings are review suggestions, not definitive legal advice. Indexing is not reviewing; missing/failed pages must be visible. Full document coverage alone does not guarantee every possible error is detected. Exact quotes preserve extracted text; OCR uncertainty requires original-page inspection. Source hashes are verified by the trusted storage service, not by accepting model-provided fragments. D01 contracts do not change current upload caps, enable a new endpoint, or claim a functional editor. The schema page ceiling is a defensive metadata bound, not a service quota.
