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

## J04–J05 first increment

- Stable Work/STARS dependency waves now compute each node depth once instead of repeatedly scanning all remaining nodes; status projection uses an ID map. Existing validation and wave order are retained. The executor and autonomy rules are unchanged.
- Context Engine reuses compaction, ranking and item byte sizes across up to three synchronous history-budget attempts. No global memory cache, cross-owner reuse, content loss or change to mandatory evidence rules. Tests compare results and check serialization count.
- First J01–J03 run 48954263142 succeeded on `8d6b0cc6f1b11a08c9840687094609074b00d884`: median routing CPU time 0.032→0.0248 ms (8 entries), 0.236→0.1706 ms (64), 0.9999→0.6624 ms (256), 4.2508→2.7779 ms (1024). Equal route outputs. Synthetic Research WARP median 120.76→54.6 ms, same six reads and digests. No live model or network measurement.
- J04/J05 runtime gains require independent measurements; this increment does not change paid concurrency, actual provider tokens or model quality.

## J06–J07 first increment

- Successful targeted J04/J05 run: 48954725305, exact SHA `9cce823513a57041f0068418e293f5fff7ae8d15`.
- Work and DAG lists now read the bounded result set with a single owner-checked SQL query instead of one query per record. Limits (80/100), project identity and ordering remain unchanged.
- Additive migration 0122 adds partial indexes for queued/running/live Work records; no historical migration or persisted JSON changes. The scheduler avoids an unused queue scan when all local slots are occupied, while reconciliation/advance still run. FIFO, CAS claims, owner fences and concurrency ceilings are unchanged.
- Migration compatibility, queue admission and owner-scope regressions are exercised in the dedicated performance workflow. Full integration CI and deployment compatibility review are still required. Index write overhead and actual queue speed remain to be measured.

## J08–J09 first increment

- J06/J07 targeted workflow 48955678822 passed on `3211acff2652560c01b11035629bf8c783422d0a`.
- Web scope deliberately limited to maintenance: stable chat widget context, stale clipboard completion protection, narrow-screen code toolbar wrapping. No design-system rewrite or layout restructuring. Visual/browser acceptance and the owner-led UX redesign remain separate.
- Desktop: repeated unchanged download-progress snapshots skip disk writes, while failed saves stay retryable and terminal changes remain synchronous. Tests count writes and exercise persistence failure. Owner/origin scoping and crash recovery unchanged. This is not a measured native Windows speedup.
- Added targeted Web typecheck/lint/tests and desktop download regressions to the performance workflow. No device actions or paid calls.

## J10–J12 first increment

- J08/J09 targeted run 48956495141 passed on `4db29c44f39cb266c77ec48de6e5a8a45d915a56`.
- Scheduler shutdown awaits the accepted external observation instead of polling setImmediate; both synchronous observer throws and promise rejection release the local tick guard. No external operation retry, no authority or lease change. An observation that never settles still needs an independent transport deadline; shutdown cannot claim it stopped.
- Process-local scheduler diagnostics expose bounded aggregate counters and the latest duration, without task/owner IDs or error text. No public endpoint added; operator presentation remains pending.
- Added a paired in-memory SQLite benchmark of the actual pending query with/without migration indexes, 1k/10k/50k rows, identical FIFO result assertion and query plans. Reports are attached to the exact candidate CI alongside routing and Research WARP. No paid calls or production load.
- Status: implementation increment ready for targeted checks, not release acceptance. Full integration CI, migration/rollback review, native Windows and browser measurements, provider latency/token measurements and broader WARP execution optimization remain open.
