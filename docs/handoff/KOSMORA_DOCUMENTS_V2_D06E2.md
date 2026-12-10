# Documents 2.0 D06e.2 — recovery drafts

One owner/project-scoped mutable checkpoint per document, bounded to 20 MB and included in project quota. Compare-and-swap tokens prevent concurrent tabs from silently overwriting one another. Autosave (opt-in) checkpoints after 5 seconds of inactivity rather than creating immutable versions. Manual save atomically consumes the acknowledged token. Stale checkpoints are retained and can be downloaded or explicitly discarded, never rebased automatically. No persistent browser storage. Privacy export, deletion and owner lifecycle fencing cover the new table.

Tests added for store, API and JSON comparison. Network loss before checkpoint acknowledgement, invalid intermediate input, editing offline and automatic merging are not guaranteed recovery cases. Full browser acceptance and CI remain pending; no deployment.
