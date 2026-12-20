# Handoff — Stars & Studio product branch

## Current delivery

- Branch: `final/stars-studio-product`.
- Draft PR: #1080, base `integration/kosmora-1.0-unified-review`.
- Initial implementation slice: safe agent duplication with unit and browser tests.
- The PR remains draft. Do not merge, deploy or promote it.

## Work completed

The copy action is available from the selected agent's overview. It preserves profile, communication preferences and active structural positions with fresh IDs, starts the copy paused, converts a copied chief to executor and omits history, memory, tasks and per-agent limits.

## Work still required before A01 can be called complete

1. Implement reversible archive/restore as a state distinct from pause and retirement.
2. Add server-side transfer for eligible unstarted work and a safe path for failed work.
3. Define how a running task is quiesced before transfer. If external side effects cannot be ruled out, stop and request owner intervention rather than duplicating it.
4. Make retirement require explicit handling of unfinished tasks and subordinate assignments.
5. Test all transitions, stale versions, revoked access and recovery after reload.

## Shared-runtime handoff

Codex owns shared runtime, local/cloud execution, provider runtime, browser/Computer Use, security, billing, deployment and final integration. Product UI must consume the shared contracts; it must not create competing runtime or permission systems.

## Verification still required

- Wait for the current PR head's CI and fix failures.
- Inspect the browser test artifact/screenshots for the Stars console at desktop and mobile sizes.
- Run the focused organization-team-console suite on the final branch head.
- Re-run full relevant CI after the final integration merge, on one exact SHA.
- Obtain live owner acceptance separately from fixture CI.
