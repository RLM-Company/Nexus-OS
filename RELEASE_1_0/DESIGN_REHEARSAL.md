# Provisional design reconciliation rehearsal

This is a disposable integration candidate, not an accepted design, release,
or production migration. Technical parent: `2b6807c0d7e1c6613a01b118f9ab52b482c1af8f`.
Design parent: `07283e9662324a49427fb5a561208e5933cf695c` (#1028), an earlier Codex snapshot.

All 26 design changed paths were inventoried against the common ancestor.
Eight modified existing non-journal paths match the technical ancestor;
17 added paths were checked absent in the technical tree. The design
migration is copied unchanged under 0129, with timestamp 1796649600039.
The technical journal is retained and extended by one entry. The original
0117 Stars preview filename is not included. No deployed database has been
inspected or changed.

The known preview watermark is blocked by the technical parent. This rehearsal
does not authorize upgrading a database on which the old preview was applied.
The final design SHA and actual migration history still require approval and
a fresh reconciliation. Independent security review and complete exact-head
acceptance remain mandatory.

The targeted workflow exercises the old technical schema on an in-memory
database, migration to the combined schema, preservation of earlier journal
rows, repeated startup and the Stars canvas API tests. Full CI is separate.
