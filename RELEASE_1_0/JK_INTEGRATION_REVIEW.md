# J/K combined technical review — 2026-12-12

## Pinned inputs

- Block I candidate PR #1017: `8be192774cdd6e06badac0a9ab1e539ff47ff9cb` (unchanged).
- J PR #1029: `af874fc0852dcc9174b9e774ef58a9b35d9f5897`.
- K PR #1030: `8e7bc29b0c6315a09813583739e08e5ff050d6b5`.
- Isolated two-parent merge: `26b16066772ebf0dcfaa868145687f4a4871f973`.

Both tracks descend from the pinned I candidate. J changed 24 files, K changed 18; no common paths. Verified the combined compare contains all 42 paths. This establishes file-level compatibility, not behavior-level compatibility. Both targeted workflows are enabled on this isolated review branch in addition to the normal pull-request CI.

## Evidence and open gates

- I: existing full CI 48875024683 passed on the pinned base; prior live evidence cannot be transferred to a new SHA.
- J: previous targeted workflow 48956999855 passed; later run 49000639749 failed formatting before benchmarks. Applied the exact logged formatter diff. Recheck the latest candidate.
- K: targeted workflow 49000760934 passed on its pinned head; previous full CI 48972201481 passed on an older K SHA. Full CI on the current combined SHA is mandatory.
- Combined: require green full CI, targeted J and K, identity checks and independent review. Inspect artifacts, exact SHAs and limits; no inferred end-to-end latency or commercial readiness.
- Migration 0122 is additive SQLite queue indexing. Verify upgrade using a disposable copy and rollback compatibility; keep the prior build and verified backup. No database mutation on the production server.
- J limitations: WARP expansion, provider latency, physical Windows/browser measurements and operator telemetry presentation remain open.
- K limitations: missing actual invoices/rates, unmetered external services, partial STARS/Studio attribution, cloud scenario only, no commercial plan activation or real checkout. No prices or allowances are selected here.
- I live acceptance, provider configuration, two-owner access, deployment/TLS/registration, backup/restore and rollback must be coordinated with the operator and Codex. The original release-plan J is deployment, not this performance track.

## Promotion rule

Do not merge into the pinned I candidate or main, deploy, run paid workloads, or activate money movement from this draft. Promote one reviewed SHA only after I evidence has been reconciled, repeat applicable live acceptance on the promoted candidate, and record operator approval. Deep UX/UI remains a separate owner-led task. No production deployment has been performed.
