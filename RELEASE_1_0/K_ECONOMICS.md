# K — Economics and commercial readiness (separate track)

Base: `8be192774cdd6e06badac0a9ab1e539ff47ff9cb`. No changes to the pinned I candidate or J review branch. This is a technical extension of G, not commercial launch.

## K01 audit

Existing foundations: G01–G04 optional reviewed maximum rates and atomic global/owner/run admission; G05–G08 versioned terms, UTC daily/monthly meters, token packages; G09–G12 frozen fulfillment offers, verified payments, read-only finance admin and dual-owner manual approval; G13–G14 offline monthly RUB scenarios. Reuse these canonical mechanisms. Do not duplicate the ledger.

Existing gaps: real invoices and actual rates, metering for tool/search/cloud compute, mission-wide monetary attribution, recurring charges, refunds/reversals and live payments, real two-owner MFA acceptance. Prospective admissions are neither bank balance nor guaranteed provider-side charge caps.

## K02–K03 first increment

- Shared pure quote function uses exact provider/model/meter and valid price window; same integer upward rounding as atomic admission.
- Offline workload calculation for explicit counts of calls and units, separate token and per-operation media meters, single currency, known subtotal and null total on missing prices. No ledger mutation or provider call.
- Commercial tier prices and quotas deliberately unset. Existing plan snapshots and admission semantics remain unchanged.
- K03 still needs a reviewed entitlement catalog, workload profiles and coverage check before activation.

## Remaining work

K04 quota reporting and safe policy changes; K05 route-aware cost visibility; K06 reconciliation; K07 mission-level economics; K08 Studio operation metering coverage; K09 cloud compute attribution; K10 finance admin; K11 admission/failure safeguards; K12 scenario sensitivity and consolidated acceptance. All require explicit evidence and no automatic money movement. Actual payments, rates and commercial terms require separate approval.

## K03–K06 increment

- K02 targeted workflow 48958362430 passed at `a954c474a32d71d701e4d046daa4f36ec3353ee8`.
- K03/K04: internal plan allowance preview uses the same calculation as atomic entitlement admission, including frozen terms, UTC limits and token credits. No reservation or customer-facing authorization.
- K05: internal route quote preview applies global/owner/run monetary ceilings and current verified rates; actual admission rechecks everything inside the existing write transaction. No route changes, no automatic price refresh.
- K06: owner-scoped read-only consistency audit pairs existing prospective receipts by admission ID, counts unmatched and inconsistent dimensions separately. Policies are optional, so unmatched does not itself prove a defect. No second ledger, no invoice matching, no payment or balance change.
- Remaining: public/operator presentation, real rate cards, full provider invoice evidence, task/mission attribution and unmetered tool/cloud costs. No commercial prices or deployment.

## K07–K09 increment

- K03–K06 targeted workflow 48969995589 passed at `1a2a3994406cd3f7d3a6b14635e6f415bc14e0ac`.
- K07: read-only graph model usage attribution through retained bound Work checkpoints and canonical project usage. Distinct run IDs prevent checkpoint duplication; other owners and unrelated project runs are excluded. This does not claim complete mission coverage or enforce a mission-wide budget.
- K08: owner-scoped media operation status counts and prospective quotes by kind, joined by exact admission identity. Actual price remains unknown; cancelled operations retain historical quotes. Text-based Studio calls and orphaned admissions are outside this view.
- K09: pure hypothetical vCPU/memory/storage resource calculator; explicit units/rates, no currency conversion and no unknown-rate zero substitution. Remote STARS runner currently reports REMOTE_NODE_NOT_CONFIGURED; live cloud metering, provider integration and enforcement remain blocked. No cloud provisioning or payment.
- These are internal functions for future owner/admin presentation (K10), not public finance endpoints. No new migration, no live request, no change to admission limits. Regression and type checks required.

## K10–K12 increment

- K07–K09 targeted workflow 48970580876 passed at `a81c7f5049cf32283bce0e1b537b463836843cdb`.
- K10: existing two-owner read-only finance summary and page now show aggregate receipt counts, inconsistent matched receipts and media operations without an exact prospective quote. No customer identifiers, no new financial write endpoint, no invoice or profit claim.
- K11: currency mismatch now reports zero remaining monetary allowance, consistent with the existing atomic rejection. Finance review ignores fenced approvers and rejects approval when either configured owner is fenced; existing MFA/origin/consent and manual-only execution rules retained. Refund-review lookup explicitly checks RUB.
- K12: optional explicit per-user service-cost stress in the existing monthly simulator, integer upward rounding and comparison with unchanged base scenario. Synthetic arithmetic, not commercial pricing or a forecast.
- Targeted regressions, Web typecheck and formatting diagnostics required. No real rates, provider invoice reconciliation, cash movement, subscription activation or cloud execution. Full integration CI and independent review remain open; K07/K08 attribution remains partial and K09 is scenario-only.

## Consolidation review — 2026-12-12

- K10–K12 targeted run 48972075535 and full CI run 48972201481 passed on `c0e3444075c2e293ac35ad9e8c7b34f85663b6b1`; API identity boundary run 48972201469 also passed. Draft PR #1030 remains unmerged against the pinned Block I SHA. These are historical receipts, not proof for subsequent changes.
- Follow-up graph attribution review: retained checkpoint references with no matching same-project run were silently dropped by an inner join. Count distinct unresolved references separately, without reading any foreign ledger or treating missing cost as zero. Added regression coverage for repeated missing/foreign references and an unrelated paid run. No new public API or monetary action.
- Release gate remains closed: actual invoices/rates, unmetered external services, cloud runtime, commercial catalog, real two-owner access and merchant acceptance are unavailable. Do not promote until review, exact candidate CI, and Block I coordination are complete.
