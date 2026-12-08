# Request 09 — pass StarsMissionStore to meeting routes

Owner: executor 09 (communications). Addressed to executor 01 (shared Stars wiring).

Needed behavior: a conference decision must become a real Stars assignment by the
same idempotency key. Executor 09 added an optional dependency to
`registerMeetingRoutes(...)` in `apps/api/src/meeting-routes.ts`:

```ts
stars?: Pick<StarsMissionStore, "get" | "save">;
```

Consumer: `POST /api/v1/meetings/:id/deliberation/dispatch` takes a persisted
follow-up `idempotency_key`, `mission_id`, `node_id`, finds the follow-up in the
deliberation, verifies the target, and writes a deterministic node message to the
real mission. A replay returns the same message (200), no duplicate assignment.

Required wiring in `apps/api/src/app.ts` where `registerMeetingRoutes({...})` is called
(around line 1680): add one compatible line

```ts
...(dependencies.starsMissionStore ? { stars: dependencies.starsMissionStore } : {}),
```

Compatibility: optional. Without the line, the endpoint returns
`503 STARS_DISPATCH_NOT_CONFIGURED`; all existing meeting routes behave as before.
No contract, migration or DB schema changes.

Verification: `apps/api/test/stars-conference-api.test.ts` covers create → follow-up
→ dispatch → replay → cross-owner denial with an injected store.
