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
