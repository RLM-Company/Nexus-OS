# M — Infrastructure and deployment preparation

Base: `ea2aaa9e9dafa81b529b9d828318007a8d0a4a19` (J/K review PR #1032). Separate review candidate; no production action.

## M01 repository audit

Existing infrastructure: alpha Compose API/web/owner access/Caddy, optional pinned SearxNG and isolated executor/reader sidecars; reproducible source archive and Linux image receipts; SQLite online backup, continuity bundle and restore rehearsals; health/incident checks; isolated migration history verification. Existing apply/rollback shell is a printed protocol, not an actual deployment. Its snapshot presence and disk check are insufficient to establish readiness.

Production alpha uses a mutable local image tag and binds public ports 80/443. Do not copy it unchanged onto an existing host for staging. The document-reader requires a dedicated reader-only Docker socket; no generic shared daemon permission is granted by this audit. Actual host CPU/RAM/free disk, Docker state, deployed SHA, DNS/TLS and backup freshness are unverified.

## M02 offline release-input guard

Added an independent, non-mutating check of candidate/previous SHA, build receipt identity, distinct image digests, verified SQLite backup and conservative disk/memory requirements. All inputs are operator supplied; the function does not inspect a live host or authorize deployment. A valid receipt is not independent OCI verification. Tests use disposable SQLite only. No configuration secrets are read or printed.

## Required operator evidence before live staging

- Codex or the owner must provide sanitized host inventory: deployed commit/image ID, resource capacity, isolated staging allocation, existing backup/restore receipt and domain/TLS readiness. No raw environment, passwords or database contents in Git.
- Confirm exact candidate CI and independent review before promotion. Verify actual image identity and prior build, test restore on a disposable copy, ensure a separate project/network/volume/loopback port, and disable external paid dispatch until explicit approval.
- Verify provider configuration by capability, not by exposing credentials: model/registry/rates, search, image, voice, integrations, mail, payment sandbox, admin identities and spending policies. Missing optional capabilities stay disabled.
- Existing I live acceptance remains pinned separately. M03 staging, M04 backup and migration rehearsal, M05 monitoring, M06 rollback, M07 beta preparation remain open.

No server was accessed, no secret or commercial setting was changed, and no new provider call was made.
