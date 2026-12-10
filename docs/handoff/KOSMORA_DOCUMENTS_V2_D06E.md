# Documents 2.0 D06e (first increment)

- Opt-in autosave after 30 seconds of inactivity, using the existing immutable revision boundary. Manual saves remain available. No writes on failed automatic retries.
- If a request may have committed, a read confirms only the exact candidate at the immediate next revision. Otherwise conflicts preserve the open draft and require explicit user action.
- Navigation is disabled during editor operations. Citation membership and numbered-list sequence are precomputed in linear time.
- Autosave remains off initially because the current immutable history has 200 revisions and 100 MB per-document limits. A separate bounded checkpoint store, account-scoped recovery across reloads, browser acceptance, and quota-aware compaction remain pending. No browser storage of document contents is introduced.
- No production activation; stacked on D06d.
