# G13–G14 — Scenario economics and consolidated acceptance

G13 adds a local admin-page monthly scenario calculator. No default commercial numbers, currency conversion, live API cost lookup or write to the accounting ledger. All money is integer RUB minor units; rates are basis points. Explicit inputs cover paid/free users, subscription price, per-user service costs, fixed costs, payment fees, refund share and a hypothetical turnover-tax rate. Per-subscriber contribution uses conservative rounding; break-even is a sufficient bound under the stated assumptions, not a forecast or actual profit.

G14 applies previous formatting diagnostics and verifies accumulated G API, database and browser-side calculation contracts on one exact candidate. A previously admitted attempt remains fenced when policies are disabled. Finance approvals expire even after approval, and an administrator change invalidates the displayed pending approval state. No automated money movement.

## Release blockers

- Real provider pricing, metering and actual invoices remain unavailable. Cost admission covers AccountStore paths, not all external tools, research infrastructure or cloud compute.
- Optional spend and entitlement policies remain unconfigured. No user commercial prices or activated recurring billing. No automatic release of prospective allowances, no real refund/reversal workflow.
- Payment provider activation, real authenticated two-owner/MFA access, legal/merchant prerequisites, bank statements, actual reconciliation and independent release review remain necessary.
- Finance approval is manual-review evidence only, not a bank mandate. Admin proposal mutations remain API-only.
- Browser acceptance and full monorepo CI are separate gates; no production deployment or main merge. A failed gate must be fixed, not waived.
