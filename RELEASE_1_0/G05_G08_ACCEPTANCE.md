# G05–G08 — Entitlement and quota foundation

The optional KOSMORA_ENTITLEMENT_POLICY_JSON defines a default plan and a bounded catalog of versioned plans. Each plan explicitly lists allowed meters with positive daily and monthly limits. No commercial price, default commercial allowance or payment provider is activated.

- G05: server-side entitlement admission in AccountStore; omitted meters are denied. Issued terms freeze the exact plan snapshot. Scope is metered calls only, not every UI feature or external tool.
- G06: UTC calendar day/month prospective admission receipts; all attempts in the period count across plan changes, daily caps cannot be bypassed with credits. No automatic release on cancellation; historic calls before activation are not backfilled.
- G07: internal non-cash model token packages, unique trusted grant references, atomic consumption beyond the monthly included allowance. No withdrawal, transfer, currency value or public credit grant API.
- G08: internal immutable plan term grants with explicit validity, idempotency, no overlapping terms, future renewal/change via a subsequent term, automatic fallback to default on expiry. No recurring charge, real payment conversion, immediate mid-term upgrade or cancellation workflow yet.

Policy is disabled by default. Existing operator token and monetary limits remain independent and apply together. Entitlement admission rolls back if monetary or token admission fails. Owner quota endpoint reports status and available package units. Privacy export includes the retained receipts. G09 must bind verified payment evidence to a frozen fulfillment offer before any commercial activation. No funds, external payment requests, provider configuration, deployment or main merge.
