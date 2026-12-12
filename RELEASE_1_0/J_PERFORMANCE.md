# J — Performance and stabilization track (proposal)

Separate from the original release-plan J (deployment). Block I QA continues on its pinned candidate. Base: `8be192774cdd6e06badac0a9ab1e539ff47ff9cb`.

## J01–J03 first increment

- J01: paired CPU routing benchmark against the exact base SHA; 8/64/256/1024 synthetic entries, four objectives, priced and unpriced requests, equal output receipts, alternating arms and warmup. Existing Research WARP synthetic benchmark retained. No paid calls.
- J02: choose the winning route in a single pass rather than sorting all eligible routes; clone only active, nonexpired registry entries. Configuration, role, capability, privacy, context and cost filters remain unchanged. No caching of decisions or credentials.
- J03: this change optimizes the common model routing path for Chat, Work and STARS. It does not change agent scheduling, introduce speculative calls or prove an end-to-end speedup. Research WARP remains independent.

## Acceptance

Targeted routing tests, typecheck/lint and exact-pair measurement must pass. Report p50/p95 as observations, not timing assertions. Full integration CI and review are required before promotion. No claims of provider token savings, live latency improvement or real parallel agent execution from these measurements.

## Remaining

Context/agent scheduling and bounded parallelism, SQLite and file storage, browser/desktop performance, cancellation and recovery telemetry, resource budgets and real paired provider measurements remain open. No modification of the Block I release candidate or VPS.
