# Request 09 — export Stars deliberation leaf

Owner: executor 09 (communications). Addressed to executor 01 (shared Stars exports/contracts).

Needed behavior: `packages/core/src/stars-deliberation.ts` is a pure leaf module
(topic/moderator/participants, arguments for/against, objections with weak point
and proposal, decisions with recorded basis, idempotent follow-up keys).
The communications API imports it from `@cosmora/core`.

Change request: keep one export line in `packages/core/src/index.ts`:
`export * from "./stars-deliberation.js";`
It is already present in branch `stars/09-communications-20261208` as a minimal
one-line addition. No shared contracts, DB schema or app.ts changes are needed.

Consumer: `apps/api/src/meeting-routes.ts` deliberation routes and tests.
Compatibility: additive only; no existing export is renamed or removed.
Verification: `pnpm --filter @cosmora/core test`, `pnpm --filter @cosmora/api test`.

If executor 01 prefers to apply it themselves, merge only that line from the branch.
