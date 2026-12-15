# Defects and known gaps

## Confirmed gaps from source review

| Priority | Area | Finding | Required closure |
|---|---|---|---|
| P1 | A01 lifecycle | Retired principals are immutable tombstones; no reversible archive/restore state exists. | Add a separate archived state, server validation, restore path and tests. |
| P1 | A01 task transfer | Existing organization reassignment is not a general transfer mechanism. Candidate lookup admits only a failed node with exactly one attempt; coordinator also requires a failed first Work, no active execution, no published artifacts, no dependencies, no wait and no prior communication. | Add explicit safe transfer for eligible unfinished work and owner intervention for unsafe running work. |
| P1 | A11 runtime | Current Stars runtime UI reports local/cloud unavailable and handoff disabled. | Integrate only after the shared runtime contract and live runner exist. |
| P1 | B links | Manual canvas links are described by the UI as manual notes; observed chat/task edges are derived from recorded events. A manual edge must not be presented as an execution dependency or permission grant. | Either implement a versioned server-side semantic relationship or label the edge as visual-only. |
| P2 | A02 visual identity | Avatar/skin preferences are stored in browser-local preferences, not the organization configuration. | Decide whether cross-device sync is required and add server persistence if approved. |
| P2 | C collaboration | Existing invitation and membership APIs do not by themselves prove simultaneous two-account collaboration or safe revocation during execution. | Complete the two-account acceptance scenario. |

## Not yet audited

Image Studio, Gallery, Sites, Games, Forma, Documents, Tables, Presentations, file analysis, Deep Research and cross-module artifact transfer have not yet been audited on this branch. Do not describe them as complete or defective until source and tests are inspected.
