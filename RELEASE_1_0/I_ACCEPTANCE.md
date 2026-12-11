# I — Closed acceptance of Kosmora 1.0

## Candidate preparation

The integration branch `integration/kosmora-1.0-acceptance` combines the staged A–H candidate, not a public release. The preceding H head is `000d8378620d84cbb147f355ac7981174e38ea55`. Its consolidated run 48787063600 passed 179 Vitest tests, API typecheck, backup/incident checks and secret scanning; six formatter findings remained. Those exact diffs are applied in merge commit `e9c9d270f84d81376947bfc84db562e0c85eeba5`. Results on the previous SHA are historical only.

Main at `b79d451f97ea6b81fd8d0fe15a82edd14c17754a` is incorporated as a second parent. Compared with common ancestor `6776e499779b45e43bb4fc0c22ce27f25685dc8d`, its only file change was the Documents review browser test. The candidate already uses the accessible comboboxes and visibility assertion from main, scoped to the named review group, and retains the task and final report assertions. Keep that stricter candidate test. Main itself is not updated.

## I01 — Exact-candidate automated evidence

Run all of the following on the final head (not a previous SHA or a formatter-modified checkout). The main CI, identity, Windows and native Office workflows check out the PR head explicitly. Existing targeted workflows are enabled for this same-repository integration branch. Existing rollback rehearsal already recognizes integration branches. No paid/live steps are enabled.

| Gate       | Required evidence                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------ |
| Monorepo   | CI quality gate, local mock rehearsal, all browser suites, actual isolated OCI executor          |
| Studio     | Games/Sites/Office artifact roundtrips; Image/Research acceptance; native DOCX interoperability  |
| Runtime    | C Chat/Work/STARS/WARP/schedule/UI acceptance                                                    |
| Execution  | D sandbox/desktop/STARS acceptance, Windows installer and upgrade/uninstall on disposable runner |
| Providers  | E consolidated provider/search/media/integration and agent tests                                 |
| Voice      | F media/session fixtures only; Jarvis and realtime are deferred                                  |
| Economy    | G consolidated ledger, quotas, payments and finance controls                                     |
| Security   | H consolidated identity, recovery, isolation, privacy, backup and scanner                        |
| Continuity | Release rehearsal: two-build rollback, independent readback and browser handoff                  |

No gate is PASS until the exact SHA run and its required jobs are successful. Skipped, missing, cancelled or stale runs are not acceptance. Any candidate update invalidates earlier evidence for the final SHA. Preserve CI links and synthetic artifacts. Independent review remains required.

## I02–I10 — Live matrix

The historical 3 December acceptance documents earlier deployments and limited actual Work/STARS generation. It cannot certify this candidate. No real credentials, payment, external model request, device operation or VPS deployment is authorized by this change.

| ID  | Scenario                       | Required live evidence                                                                                                                      | Initial state                       |
| --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| I02 | Model runtime and Chat         | configured non-mock route, current registry, real streamed response, actual usage and cancellation; bounded approved budget                 | blocked: staging/approved route     |
| I03 | Koswork and STARS              | verified artifacts, critic, explicit retry, cancellation, two independently authenticated collaborators                                     | blocked: staging/accounts/model     |
| I04 | Koscode and computer           | one reviewed scoped Draft PR in disposable repo; physical Windows install, reconnect, revoke and recovery                                   | blocked: product credentials/device |
| I05 | Studio (seven modules)         | actual generated/editable files, reopen, export/readback, references; Sites/Games supported runtime only                                    | blocked: staging/model/media        |
| I06 | Deep Research and integrations | real sources and evidence, configured search, Drive/GitHub/MCP and service scopes/revoke; no unapproved writes                              | blocked: external setup             |
| I07 | Voice                          | real microphone, STT/TTS and cancellation; Jarvis and full duplex deferred by owner                                                         | deferred/blocked                    |
| I08 | Economics                      | verified current rates, actual usage reconciliation, test-mode merchant receipt and exact-once fulfillment; no real charge without approval | blocked: pricing/merchant           |
| I09 | Identity and privacy           | two real test accounts, email/OAuth, MFA/recovery, owner isolation, export/delete, full-volume backup and incident delivery                 | blocked: staging/mail/accounts      |
| I10 | Release readiness              | agreed P0/P1 closure, independent review, exact build, isolated recovery and verified rollback                                              | pending I01 and live matrix         |

Each live receipt needs scenario ID, exact source/build SHA, operator approval reference (where needed), execution environment, observed result, bounded resource use, sanitized artifact digest, and explicit limitations. Never put secrets, private customer data or raw session tokens in Git. For unavailable services, report blocked/deferred, not synthetic PASS. No automated retries of uncertain external effects.

Existing scripts: `scripts/manager-live-preflight.mjs`, `scripts/live-ai-work-acceptance.mjs`, `scripts/live-coscode-acceptance.mjs`, `scripts/media-live-acceptance.mjs`, `scripts/presentation-v2-live-acceptance.mjs`, `scripts/run-computer-control-live.mjs`, and `scripts/vps-live-acceptance.mjs`. Inspect their explicit scope and admission controls before operator use; do not invoke paid or device-mutating paths automatically.

## Consolidated operator batch

The `release-batch` selection in Model provider connection check runs the remaining locally executable acceptance contracts for I03–I09, then the bounded six-request STARS scenario. The separate API tests use fixtures without provider credentials. Only the isolated live step receives the existing model key. It checks read-only media/search readiness and empty usage before executing STARS. I02 is not repeated automatically; historical receipts are retained with their own exact source SHA. The batch stops at the first failing step and never automatically retries an uncertain paid request.

The batch is not a public release or a substitute for the live matrix. In particular it does not authorize an external repository write, Windows device access, media generation, external search, OAuth, payment, account recovery or backup. The readiness inventory reports these gaps even when the batch succeeds. The existing per-scenario choices remain available for explicit targeted recovery.

## Exit criteria

I01 green, required live scenarios verified or explicitly removed from public scope, zero unresolved P0/P1 for that scope, independent review, and operator authorization before staging promotion. Until then this is an internal candidate only. No main merge, production rollout or release date guarantee.
