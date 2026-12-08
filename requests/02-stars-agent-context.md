# Request 02 — Stars agent context endpoint

Owner: executor 02 (memory/context). Addressed to executor 01 (owns Stars app/server/routes integration).

## Required behavior

Expose a read-only endpoint that returns the per-step context package for a Stars mission agent:

```
GET /api/v1/stars/missions/:id/agent-context?step=<step>
```

Response (JSON, private/no-store):

- `format: "kosmora.stars-agent-context.v1"`
- `target` {agent_id, business_id, project_id, step}
- `items` — allowed knowledge with origin/scope/freshness
- `bytes`, `budget_bytes`, `omitted`, `denied`, `revoked_refused`
- `requirements_sha256`, `handoff_included`, `answer_evidence`

## Consumer and compatibility

- Implementation is in `packages/core/src/stars-agent-context.ts` and `stars-agent-memory.ts` (exported from core barrel); pure, no DB.
- The endpoint must be owner-scoped and must resolve the mission's business/project from the existing Stars mission store, not from request fields.
- Source exclusions/revocations come from the existing `project-sources` / context-memory source receipt stores. A revoked source must be refused before packing.
- No new DB columns, no new contract fields, no changes to Stars mission state. Additive route only.
- Register next to `registerStarsMissionRoutes` in `app.ts`; do not change other executors' routes.

## Verification already done by 02

- `stars-agent-memory.test.ts` 6/6, `stars-agent-skills.test.ts` 3/3.
- Two-project isolation, requirement preservation after restart/replacement, and post-revocation refusal are covered by deterministic tests.

Until 01 connects the route, executor 02's delivery is a library/adapter slice, not a claimed end-to-end Stars UI feature.
