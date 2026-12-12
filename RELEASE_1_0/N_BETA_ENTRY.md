# N — Closed beta entry checklist

This is a release gate, not a launch announcement. No invitations have been sent.

| Gate              | Required evidence                                                                      |
| ----------------- | -------------------------------------------------------------------------------------- |
| Candidate         | Exact SHA, CI, independent review, image identity                                      |
| Staging           | Isolated host, private access, health, migration and restart receipts                  |
| Recovery          | Verified off-host backup, restore in fresh volume, previous image and forward snapshot |
| Identity          | Separate accounts, session revocation, MFA, privacy and cross-owner isolation          |
| External services | Capability-specific live receipts; unavailable capabilities remain disabled            |
| Cost              | Reviewed rates, admission caps, emergency stop, bounded approved trials                |
| Beta scope        | Owner-approved testers, feature list, limits and consent/privacy notices               |
| Operations        | Named incident owner, feedback channel, stop/rollback criteria                         |

The operator must record evidence and decisions for the exact promoted candidate. Synthetic results do not prove provider reliability, billing, production TLS or account delivery. No test accounts or commercial prices are invented.

## Stop conditions

Stop admission and investigate any cross-owner leak, lost artifact, duplicate external operation, unaccounted charge, failed backup/restore or broken authentication. Preserve evidence without logging private prompts, credentials or customer files. Do not silently retry an uncertain paid operation. Do not automatically restore an older snapshot over active data.

No beta launch until the owner has approved the scope, account access and applicable live gates.
