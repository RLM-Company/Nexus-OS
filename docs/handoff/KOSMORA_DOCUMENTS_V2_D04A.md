# Documents V2 D04a — versioned template catalog

Adds seven built-in Russian-language editable templates (blank, essay, research, report, memo, letter, meeting minutes), explicit template revision provenance in the backward-compatible document schema, isolated catalog copies and deterministic initial block IDs. The factory supplies empty editable body paragraphs rather than fabricated content or sources. A4 academic style is a configurable preset, not a claim of GOST or institution compliance; formatting lock is opt-in. The factory returns the input shape for DocumentsV2Store.create.

D04a does not yet expose catalog routes, custom template upload, a visible editor, or model generation. D03 acceptance remains an independent release gate; this branch is stacked on its formatting fix. Tests included, CI pending.
