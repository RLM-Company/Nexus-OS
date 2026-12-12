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

## M03–M04 increment

- M02 workflow 49003539924 passed its test stage, failed only formatting. Applied the exact logged formatter changes. Recheck on the new SHA.
- Added standalone offline staging Compose definition: dedicated internal network and project-scoped volume, immutable local image ID, no exposed ports, external credentials, production mounts or automatic restart. Web shares the API namespace to preserve the existing loopback-only rewrite. A resolved Compose configuration guard checks this structure; no actual containers are started by this test. Never combine this file with alpha overlays. Live staging remains blocked on operator inventory, independent image verification and a safe isolated host allocation.
- Added disposable continuity restore drill using the existing canonical backup API, independently supplied manifest digest, SQLite and external file readback, two separate restore directories and unchanged source bundle. No production backup created or exported. Full backup must include quiesced artifact writers and separate protected key custody; SQLite alone is not full disaster recovery.
- Existing combined J/K rehearsal run 49002967165 passed on the parent candidate; not transferable to this increment. New targeted CI includes the offline configuration and backup checks. No external API or paid operation.

## M05–M07 increment

- M03/M04 run 49004723932: 15/15 release-input, SQLite and continuity tests passed. Compose test failed at module resolution before configuration validation. Corrected both relative paths; no safety assertion removed. Actual Compose validation remains pending.
- M05: extended the existing local incident check with an optional loopback Web HTML/status probe, bounded timeout, no redirects and sanitized alert codes. No new notification transport or installed timer.
- M06: independent offline rollback-input check verifies both pre-upgrade and forward SQLite snapshots against operator-supplied digests, distinct paths and ordered timestamps. Does not verify schema compatibility or external artifact recovery, select an image/volume, authorize or execute rollback. Existing two-build rehearsal remains mandatory.
- M07: recorded closed-beta entry gates and stop criteria in N_BETA_ENTRY.md. No testers invited, no production access opened.
- Owner participation will be required for actual host inventory, staging allocation, verified external backup and live credentials/cost approval. Until then only repository and synthetic CI work is possible. No production deployment or real request.
