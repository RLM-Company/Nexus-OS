# 08_HARNESS Stars — OC3 executor (Dec 6, 2026)

## Area

Stars missions, hierarchy/delegation, context, replacement/handoff, errors/retry,
shared access, event/scheduled triggers, team map and agent dialogs.

## Baseline (owner-approved vs proposals)

- OWNER APPROVED: A0–A6 autonomy spec (`docs/constitution/specifications/autonomy-schema-v1.1.md`);
  Stars owner decisions table (`docs/product/STARS_OWNER_DECISIONS_RU.md`):
  hierarchy, unique accountable manager, separate technical vs human acceptance,
  per-agent context + shared team context, transfer unfinished work, low-cost background.
- NOT APPROVED: numbered "Предложения по совместной работе" 1–10 in that document
  (explicitly "требует согласования"). Do not implement them as binding policy.

## Scenario matrix (scope)

| #   | Scenario                                                                         | Coverage in main before this work                |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | Create team, roles, goal, independent/dependent tasks                            | core + API (stars-full-scenario, delegation-api) |
| 2   | Manager delegates within authority; executor returns result; acceptance separate | core (verify/combine/accept), API (real-team)    |
| 3   | Personal context isolation + allowed shared materials                            | core (`canReadContext`)                          |
| 4   | Replace/remove agent, transfer unfinished, keep accepted results                 | core (`replace`, handoff packet)                 |
| 5   | Error/timeout/retry; no re-run of succeeded agent; unknown external effect       | partial (no explicit dependency gate)            |
| 6   | Two accounts: role assignment, action limits, revoke, disabled session, download | no end-to-end API test                           |
| 7   | Event/scheduled triggers, no paid polling loop                                   | core event gate (`shouldWakeStars`)              |
| 8   | Actual state in team map/dialogs                                                 | web components exist                             |

## First gap (this loop)

Dependent results are accepted in `stars-mission.ts` even when prerequisite agents
have not finished. `dependencies` is preserved in delegation but not enforced in
the mission state machine. Fix with a pure gating check; prove with core tests.
Then close the two-account shared-access path with an API test.
