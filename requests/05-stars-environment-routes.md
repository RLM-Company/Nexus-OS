# Request 05 — register Stars environment routes

- **From:** executor 05 (cloud runtime / environment handoff)
- **To:** executor 01 (Stars app/server registration point)
- **Consumer:** `apps/api/src/stars-environment-routes.ts`
- **Change requested:** in `apps/api/src/app.ts` / `server.ts`, call
  `registerStarsEnvironmentRoutes({ app, identityFor, localRoot, handoffRoot })`
  alongside the other Stars routes. `localRoot` and `handoffRoot` must be
  owner-scoped isolated directories from the existing workspace configuration;
  no new credentials or network access is introduced.
- **Routes added:**
  - `GET /api/v1/stars/environments` — honest availability/capabilities
    (local isolated sandbox available; remote/cloud reported unavailable
    until a real node is configured; no desktop/browser claim);
  - `GET /api/v1/stars/environments/observation/:taskId` — durable observation;
  - `POST /api/v1/stars/environments/handoff` — durable, idempotent handoff
    preparation with permission and external-effect checks;
  - `GET /api/v1/stars/environments/handoff/:taskId` — recovery state.
- **Compatibility:** purely additive leaf module. No existing route or contract
  changed; no migration, no pricing, no new permissions. Until #1 registers it,
  the module is imported by tests directly; no duplicate implementation exists.
