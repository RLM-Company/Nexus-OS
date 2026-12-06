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

## Closed in this delivery

| #   | Scenario                                                                         | Status                                                                        |
| --- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | Create team, roles, goal, independent/dependent tasks                            | covered by main scenarios + dependency gate test (core 27/27)                 |
| 2   | Manager delegates within authority; executor returns result; acceptance separate | covered by main scenarios (core/API)                                          |
| 3   | Personal context isolation + allowed shared materials                            | covered by core (`canReadContext`)                                            |
| 4   | Replace/remove agent, transfer unfinished, keep accepted results                 | covered + late-failure guard (manager crash keeps completed results)          |
| 5   | Error/timeout/retry; no re-run of succeeded agent; unknown external effect       | dependency gate + completed-agent guard; unknown external effect stays a stop |
| 6   | Two accounts: role assignment, action limits, revoke, disabled session, download | new end-to-end API test (2/2)                                                 |
| 7   | Event/scheduled triggers, no paid polling loop                                   | existing core event gate (`shouldWakeStars`)                                  |
| 8   | Actual state in team map/dialogs                                                 | existing web components; not re-verified by browser in this loop              |

## Commits

- `f86b3d51` — dependency gate in the mission state machine.
- `6da8f1cf` — two-account shared-access API test.
- `3380ab9d` — late timeout/manager crash does not overwrite succeeded executors.

## Open items

- Browser acceptance for the team map/dialog panels was not run in this loop (no UI change).
- Live external OAuth/service effects remain outside the assigned scope (DS3/owner scenarios).
