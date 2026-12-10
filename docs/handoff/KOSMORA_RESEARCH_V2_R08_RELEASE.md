# R08 — Deep Research 2.0 release candidate

Integration base: `integration/kosmora-tables-release` (4398ea72). Includes R01–R07 as a cumulative branch, without merging to main.

## Acceptance gates

- Targeted research API tests, web unit tests, typecheck and lint.
- Pinned formatter output must be committed; monorepo quality gate must pass without suppressions.
- Browser acceptance with local integration fixtures: owner-approved plan and scope, stored evidence, report navigation and exports, explicit continuation, restored long draft, inherited limits, parent linkage and original report immutability.
- Existing owner/project isolation, budget ledger, cancellation and legacy Search regression suites remain in place.
- Full CI and review before merge. No real provider dispatch has been performed by this release task; production live provider acceptance is separate.

## Status

Release candidate, not production release. R06 targeted CI passed after optional-plan fix; R07 targeted CI was in progress when the candidate was created. R08 CI and browser acceptance remain pending. Known inherited formatting findings are covered by formatter diagnostics. No paid API keys or secrets added. The branch does not integrate unrelated concurrent main-targeted PRs; reconcile them before final merge if needed.
