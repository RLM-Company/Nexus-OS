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
