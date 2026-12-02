# Validation and integration

Run from the repository root with dependencies installed:

```text
pnpm --filter @cosmora/api typecheck
pnpm --filter @cosmora/api exec vitest run test/developer-task-runtime.test.ts test/developer-api.test.ts test/identity-boundary.test.ts test/parallel-route.test.ts --maxWorkers=2
pnpm --filter @cosmora/api exec vitest run test/manager-work.test.ts --maxWorkers=1
pnpm --filter @cosmora/db test
```

The new API integration tests use real HTTP routes, SQLite migrations, the actual
ModelGateway and Work coordinator, with an injected deterministic model adapter.
They cover execution + critic + verified download, scoped idempotency, key/owner
boundaries, A0 approval preservation, lost-binding recovery after configuration
change, revoke/cancel, late draft suppression, corrupt-file denial, queue saturation,
canonical receipts including unknown usage, and the external Node client over HTTP.
No external model/network service is contacted by these fixtures.

Database tests cover legacy request replay, cross-key separation, terminal-state
preservation, >100 waiting bindings, upgrade from 0083, repeat migration, foreign
keys and SQLite integrity. The existing 0078–0083 release-wave assertion remains
bounded to that original wave; its upgrade matrix also tests the new table.

Before integrating, verify migration 0084 is still free. If another delivery uses
it, renumber only this new unpublished migration and its journal entry; preserve
published migration hashes. This branch starts from the stable main, not from the
team assignment documentation branch. Preserve other executors' source branches.

Evidence categories: local model-fixture acceptance is provided here. Full CI must
correspond to the final candidate SHA. Real provider, VPS version, owner Windows
and first-group acceptance remain separate and are not claimed by this delivery.

Local results on 28 November:

- Full database suite: 55 files / 285 tests passed, including migration upgrade.
- Work regression + developer API tests: 113 passed (includes overlapping tests).
- API/identity/parallel focused suite: 35 passed before adding the external-client case.
- Final task-runtime suite with the external HTTP client: 8 passed.
- API TypeScript, targeted ESLint, Prettier and git diff --check passed.

These counts describe separate runs and must not be added as unique tests.

Known remaining API work: outgoing durable webhooks, canonical accounting for
ordinary/parallel developer chat calls, explicit uploaded file-reference binding.
No old queued task without a project is silently granted a project or executed.
