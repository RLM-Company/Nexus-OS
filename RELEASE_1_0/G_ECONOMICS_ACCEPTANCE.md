# G — Economics foundation

Existing canonical account/usage ledgers and payment store remain the source of truth. No new tariff price, paid checkout, payout or subscription is activated.

- Optional operator-managed lifetime per-owner token ceiling: KOSMORA_OWNER_TOKEN_CEILING (1 to 2000000000). Owner preferences may lower it but cannot raise or remove it. Admission remains in the same SQLite transaction and includes unsettled reservations. If not configured, existing owner limits remain unchanged.
- Owner-only quota status reports operator, owner and effective limits separately. This is a token limit, not a currency spending guarantee.
- Payment catalog exposes existing configured prices only. No recurring subscriptions or plan entitlements are inferred.
- Atomic order creation blocks a second unresolved checkout for the same owner/customer reference/plan, even with a new idempotency key. Existing replay semantics remain. Verified terminal evidence and owner authorization are required.
- Existing cost summary distinguishes calculated costs, unknown amounts and unresolved holds. It is not a provider invoice. Previous F formatting corrections included; Jarvis remains deferred.

Commercial price points, monthly plan entitlements, monetary ceilings, actual provider invoice reconciliation, refunds, payouts and live checkout acceptance remain open. No external financial action or deployment.
