# Final review candidate — 2026-12-12

This is an isolated technical review, not a release approval.

- Original I candidate PR #1017: `8be192774cdd6e06badac0a9ab1e539ff47ff9cb`.
- Combined J/K PR #1032: `ea2aaa9e9dafa81b529b9d828318007a8d0a4a19`.
- M PR #1033: `857e2a8cdd44d1bb9ea37d4f5ec860243bdd1fd4`.
- Codex I QA fixes and reports: `fedbcf444fdc315adaa147d3751c2e44d2a3cd24`.
- Two-parent integration: `75bf1c45e2dd39ab81925f03f824d5f745fbf9d6`. Compared both inputs against I: 56 J/K/M paths and 10 QA paths, no overlapping changed files, all 66 paths verified in the combined tree.

Historical evidence (not transferable as exact-SHA live acceptance): combined J/K targeted runs 49002962906 and 49002962941, full CI 49002967130, Windows 49002967176, identity 49002967049 and rollback 49002967165 passed. M targeted run 49005668062 and rollback 49005697105 passed; full CI 49005697081 still running at review. Codex I reports describe six real model requests on the original SHA and a read-only VPS audit. The QA changes require their own exact-SHA regression review. No new paid request or server action has been performed here.

## Remaining critical path

1. Run full CI and targeted J/K/M on this exact candidate. Check independent review, source/build identity, Linux OCI and rollback receipts. Do not waive skipped or failed mandatory checks.
2. Select an isolated staging runner or separately approved VPS. Codex measured approximately 1 GiB available RAM on the current production host, below the 2 GiB build sizing estimate. Do not build on the production VPS or attach its volumes, credentials or Docker socket. Host readings are a historical snapshot, not current capacity.
3. Reconcile provider/identity/payment/backup evidence against the exact promoted candidate. Read I_FINAL_RUNBOOK_RU.md and N_BETA_ENTRY.md. Scope remaining live calls individually; no repeat of successful calls without reason and approval. No real payment, production database export or deployment.
4. Owner-led deep UX/UI, explicit beta scope and independent security acceptance remain separate gates. The release remains BLOCKED until those gates applicable to the agreed beta scope are met and the operator explicitly approves promotion.

All original PRs and main remain untouched. No release authorization is implied by this review.
