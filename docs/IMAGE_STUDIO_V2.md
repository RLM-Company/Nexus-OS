# Image Studio 2.0

Base: Presentations 2.0 acceptance branch. Preserve existing MediaService,
canonical accounting, immutable original asset verification and privacy lifecycle.
Do not activate additional providers or claim unsupported native settings.

## I01–I03 foundation

The new capability projection reports the configured route, native constraints,
reference count, per-owner and global admission slots. Explicitly marked Studio
image jobs can run concurrently in a single API process; all existing media calls
retain exclusive per-owner admission. Global cap stays four. The server defaults
to one slot per owner; an operator may explicitly configure
KOSMORA_IMAGE_STUDIO_CONCURRENCY=2..4 after accounting/load validation.
Each image still reserves canonical budget before provider dispatch and retains
unknown-outcome holds. No paid retry after restart or ambiguous response.
This is admission, not a durable queue. Queueing and batch UI come next.
No provider credentials or real calls are needed for tests.

## Roadmap

I04 Variations/Batch/Series; I05 reference library; I06 Character Lock;
I07 Style Lock/Brand Kit; I08 prompt assistant; I09 canvas/masks; I10 outpainting
and upscale (capability-gated); I11 gallery/projects/version tree;
I12 visual critic/model comparison; I13 workspace; I14 agent and presentation
handoff; I15 optimization/accounting/load; I16 release acceptance.
All features must preserve owner isolation, emergency stop and explicit spend
consent. No unconditional identity fidelity, no invented provider capability.

## I04 — mounted batch panel

Variations, independent prompts and shared-description series. Each request uses a
unique stable child ID and existing media consent/accounting. Up to eight items,
per-wave concurrency from the server. An ambiguous response or failed job stops
new dispatches; history recovery is read-only. This is a mounted browser queue,
not an unattended durable scheduler. Accepted job receipts survive navigation;
unsent items do not. Series repeats the same description/references, not yet a
guaranteed character or style lock. No paid calls executed during development.

## I05–I07a — reference and profile persistence

Owner-scoped immutable references (up to 48, 24 MB total, deduplicated by SHA-256),
and up to 40 versioned character/style/brand profiles, each with one or two owned
reference IDs and explicit locked attributes. Profile writes use CAS and reject
cross-owner references. A referenced image cannot be deleted until unused.
Media privacy export and fenced deletion include all profiles and original bytes.
This stores reusable identity and style anchors, not a trained identity model.
Generation/UI binding and verification remain pending. Header-based attachment
validation is inherited; no arbitrary remote URL ingestion.

## I05–I07b — reusable profile generation

Reference/profile library UI supports upload, selection, editing and deletion.
Profile generation resolves the exact owner/profile version and reference bytes
server-side, then attaches the anchors and locked characteristics to the existing
metered image edit path. Stale versions fail closed. Job fingerprint and metadata
include profile ID/version. A profile is used in variations/batch/series including
one result; additional source/refs/masks are disallowed until detached. No silent
prompt truncation, no provider-specific face embedding, no deterministic identity
match. Real image editing availability and identity fidelity need live acceptance.

## I08–I09 — prompt assistant and brush mask

Explicitly consented prompt improvement through canonical GeneralChat. Strict
bounded JSON, exact request receipt, visible model proposal, manual apply and no
image dispatch. The mask canvas draws transparent editable regions over an exact
PNG source, with brush size, bounded stroke history, undo and clear. Existing
mask dimension/hash/alpha checks remain authoritative. No paid operation until
separate generation consent. Canvas is single-mask editing, not a layered image
editor. Real mask fidelity and dedicated tool-free model isolation are pending.

## I10 — capability-gated expansion and local scaling

Prepare an expanded native-format PNG and transparent outer mask in the browser,
review the prepared draft, then apply it to the existing masked edit path. The
original subject is fitted without stretching, but can be resampled. Preparation
and local PNG scaling are free of model calls; only separate paid generation
fills the margins. Native AI super-resolution is not exposed or simulated.
Local 2x/4x interpolation is explicitly labeled and limited to 16 megapixels.
Provider edit/mask availability and generated outpainting quality need acceptance.

## I11 — projects and version lineage

Persistent owner-scoped named collections of existing verified media IDs, with
CAS, 40 collections / 100 images each, privacy export and fenced deletion.
Collections do not own or duplicate image bytes. Deleted assets are visible as
missing collection entries; remove them explicitly before saving. Version lineage
uses only stored source_job_id metadata, handles missing parents/cycles, and
allows selecting an existing eligible image for a new edit branch. No visual
similarity inference or automated recovery of deleted originals.

## I12 — visual critic and comparison

Compare one/two verified owned PNG/JPEG candidates, or one candidate against the
first immutable anchor of a specified profile version. Existing vision attachment
limits apply. Exact bytes and requirements bind a consented model receipt; strict
report validation and explicit uncertain outcome. No real-person identity claim,
automatic acceptance, or paid retry. Comparison is between results, not a fake
multi-provider arena: only the registered image model is available. Model arena
requires at least two verified routes and separate explicit cost admission.

## I13 — workspace navigation

Create, edit, character/style library and gallery navigation; editor and profile shortcuts focus the existing panels instead of creating a second stateful workspace. The active profile and actual provider readiness are visible. Added prompt style presets are descriptive instructions, not new model capabilities.

## I14 — reviewed handoff

Presentations can explicitly copy a verified owned PNG/JPEG Studio result of at most 1 MB into the presentation reference library, preserving bytes and checking SHA-256. Completed PASS-reviewed published Koswork text/Markdown artifacts can be opened from STARS as a previewable prompt draft with exact work, project, version and digest checks. No implicit model dispatch, agent spending authority or automatic publication.


## I15 — bounded spend and execution

Batch consent is tied to exact current mode, prompts, options, references, mask and profile version. Changing any input invalidates prior consent. History and individual receipts are validated before dispatch or adoption; missing or ambiguous receipts stop further waves without a paid replay. Progress distinguishes accepted, completed and unsent items. Default concurrency remains one; raising it requires explicit server configuration and capacity/budget validation. This is not a measured cost reduction or a distributed durable scheduler.

## I16 — acceptance and release gates

Added deferred-fixture integration coverage for concurrent admission, per-job reservation, no-consent rejection, cap enforcement and idempotent replay. Presentation pipeline covers owner-scoped digest-verified Studio import without a second provider call. Diagnostic CI runs pinned formatting, typecheck, lint and targeted API/web tests. These fixtures never call a live provider.

Release still requires full monorepo/browser checks on the final integrated commit, paid provider capability acceptance (including edits/masks, character/style consistency and critic), actual latency/spend/load measurement, restart and privacy deletion rehearsal, and review of stacked draft PRs. Native AI super-resolution, additional image-model routes, unattended durable scheduling, full layers, and autonomous agent dispatch/publication remain outside this slice. No production merge or deployment was performed.

## Consolidated handoff

The acceptance branch additionally includes a verified metadata-only image
handoff card (owner session, exact original SHA-256, no public sharing and no
automatic agent access to pixels), responsive result cards, and automatic
profile detachment when starting a new edit from a gallery result. The incoming
reviewed Work prompt flow and existing reviewed presentation import remain.
The divergent workspace/handoff PRs are alternatives, not extra prerequisites;
do not merge them independently. Full agent image context remains pending.
