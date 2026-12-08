# Request 05 — Stars environment handoff exports

- **From:** executor 05 (cloud runtime / environment handoff)
- **To:** executor 01 (common Stars contracts and public exports)
- **Consumer:** `packages/core/src/stars-environment-handoff.ts` → real runner adapters,
  PC↔cloud transfer, API routes for environment availability and handoff.
- **Change requested:** add `export * from "./stars-environment-handoff.js";`
  to `packages/core/src/index.ts` next to `stars-environment.js` and
  `stars-runner-boundary.js`.
- **Compatibility:** purely additive leaf module. No existing contract is changed;
  `StarsEnvironmentHandoff`, `StarsHandoffConflict`, `verifyEnvironmentHandoff`,
  `reconcileExternalEffect`, `mergeReadyFiles` are new names. No DB migration,
  no route change, no permission change. Until #1 applies it, consumers import
  the relative module path; no duplicate implementation is created.
- **Behaviour required:** target permissions must be rechecked before a new
  lease, unknown external effects block continuation, ready files carry
  SHA-256+size, exactly one active lease per task after transfer.
