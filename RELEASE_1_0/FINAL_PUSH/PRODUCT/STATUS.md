# Kosmora 1.0 — Stars & Studio product status

Snapshot: 15 December 2026. This is a working register, not a release approval.

| Item                          | Value                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Integration base              | `integration/kosmora-1.0-unified-review`                                                                        |
| Base SHA                      | `bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94`                                                                      |
| Work branch                   | `final/stars-studio-product`                                                                                    |
| Draft PR                      | #1080                                                                                                           |
| Current head at this register | `dfe6cacb4ab0f6af8cc16cdb5613c86e2c610f25`                                                                      |
| Owner-facing scope            | Stars, map, collaboration, Studio user experience and the modules listed in the FINAL PUSH brief                |
| Excluded ownership            | Shared model runtime, providers, billing, security, deployment, Koswork/Koscode and Computer Use infrastructure |

## Current execution state

**A01 — Agent lifecycle: PARTIAL.** Safe agent duplication is implemented in this branch. It creates fresh principal/assignment IDs, copies profile and active structural positions, starts the copy paused, converts a copied chief role to executor, and does not copy conversations, task history, memory or per-agent resource limits. Archive/restore is implemented with transactional guards against open tasks and active executions. Retired records are immutable tombstones. Owner-confirmed transfer of unstaged tasks is implemented through the API and task console, preserving node IDs, reports, dependencies and transfer history. Transfers require a current organization version and are rejected if any graph has been staged for the plan. Immutable per-agent configuration history is available in preferences and the team log (including archived and retired agents). Manual unstaged plans can be explicitly revalidated against the current roster with a versioned owner receipt, without losing transfer history. The existing WorkDAG reassignment path remains deliberately narrow. Exact-head tests and browser acceptance are pending; broad running-task transfer is not complete.

**A02 — Customization: PARTIAL.** Existing controls cover name, role/function, behavior, instructions, autonomy, communication tone, verbosity, address, emoji, skill tags and connected-integration tags. The preferred-language setting now persists through the roster contract and is mapped to a fixed communication prompt vocabulary. Name and description are editable in agent preferences. Server-synced visual identity (avatar, expression and planet color) is implemented; existing browser-only appearances remain a fallback until explicitly saved. Agent-specific scheduled initiatives use the existing canonical scheduler. Per-agent initiative policy restricts manual proposals and automatic evaluation without granting project permissions. General tool and connector authorization still requires the shared runtime integration.

**A03 — Hierarchy: PARTIAL.** The organization model supports nested departments, multiple assignments, chief/manager/executor roles, manager links, autonomy ceilings and cycle checks. Full cross-business isolation and arbitrary-depth acceptance still require targeted tests.

**A04 — Missions: PARTIAL.** Organization task plans, WorkDAG staging, dispatch, coordination, review and result paths exist. Their existence does not prove live model execution or successful real-device/cloud execution.

**A05 — Subagents: PARTIAL.** Temporary agent profiles and subordinate assignments exist. Bounded recursion, duplicate-task prevention and load ceilings need end-to-end acceptance.

**A06 — Communication: PARTIAL.** Owner/agent/pair/team chat and persistent message receipts exist. Verify every required group, mention, reply, attachment, search and pinning scenario.

**A07 — Conferences: PARTIAL.** Organization meetings, protocols and bounded automatic rounds exist. Live voice remains a separate runtime dependency.

**A08 — Critic: PARTIAL.** WorkDAG review and quality-result flows exist. Validate the full rubric against real artifacts and partial failures.

**A09 — Permissions: PARTIAL.** A0–A6 ceilings and server-side organization checks exist. A ceiling is not a grant; verify each requested action against the actual permission system.

**A10 — Background work: PARTIAL.** Proactive rules and scheduler paths exist. Verify triggers, opt-out, retries and delivery on the exact candidate.

**A11 — Local/cloud execution: BLOCKED BY SHARED RUNTIME.** The current Stars runtime view reports local/cloud execution unavailable and handoff disabled. Do not present a connected device or cloud runner until the shared runtime reports it.

**A12 — Computer interaction: EXTERNAL DEPENDENCY.** Computer Use and physical input arbitration belong to the shared runtime executor.

**B — Stars map: PARTIAL.** Interactive map, saved canvas positions, zoom/pan, satellites, relationship display and inspector exist. Manual canvas links are not automatically execution permissions or task dependencies. Keyboard/mobile alternatives and the real effect of each link type need acceptance.

**C — Collaboration: PARTIAL.** Membership, invitations, roles and scoped memory mechanisms exist. Two independent real accounts, simultaneous edits, revocation during work and personal-agent isolation remain required acceptance scenarios.

**D–O — Studio and cross-module experience: NOT YET AUDITED ON THIS BRANCH.** Preserve existing implementations until each module is inspected. No module is marked complete from a directory, prototype, API or skipped workflow alone.

## Evidence discipline

Use only the exact head SHA for test claims. Distinguish code implemented, unit-tested, CI-tested, fixture-tested, live-tested and owner-accepted. A skipped workflow is not a pass. No public release, deployment or merge is authorized by this register.
