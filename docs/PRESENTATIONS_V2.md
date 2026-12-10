# Presentations 2.0 — P01 storage foundation

Image-first presentations complement the existing editable PPTX workflow. Each rendered
slide is an independent immutable binary, not a base64 field in the legacy deck JSON.

P01a adds migration 0101 and an internal owner-scoped render store. A render binds to
a saved deck version and a slide ID. Late outputs for a changed deck are refused;
duplicate bytes for the same slide and source revision return the existing ID.
Reads verify byte length and SHA-256. Deck deletion cascades to renders; account export
enumerates metadata and provides original binaries through the existing privacy route.
The privacy fence blocks even duplicate writes.

Provisional safety bounds: 8 MiB per render, 4096 per dimension, 8 million pixels,
256 MiB and 2000 render records per owner. These are storage guards, not pricing plans.
The store accepts already-normalized trusted PNG/JPEG output; header inspection is not
a complete image decoder. Before public admission, validate/decode provider or uploaded
bytes in the render pipeline. No remote URL fetch, paid inference or public upload
endpoint is introduced here.

P01b adds migration 0102 and immutable draft manifests with source mode/text, reference
mode, design direction, ratio, quality, numbering, text preservation and ordered slide
directions. Saves require the current manifest and legacy deck versions. Explicit render
selection verifies the owner, deck, slide, source deck version and actual bytes. Keep
the latest 20 manifest snapshots and include them in privacy export and cascading deletion.
A manifest is draft configuration, not a publication receipt or permission to run a model.
A changed deck requires a new manifest save; old snapshots remain readable. Reference
asset IDs, generation job identity, render freshness against design changes, automatic
selection and public API admission remain separate follow-up work. Legacy JSON/PPTX
remains unchanged.
P02–P12 follow the agreed roadmap: content intake, references, art direction, slide planning,
image generation, visual critic, full-bleed PPTX, editor, Koswork/STARS, cost and acceptance.
Native 16:9 provider support must be proved; normalize/crop with explicit safe areas when
unavailable. Never stretch a mismatched image or silently claim editable text in a raster slide.

## P02 — source intake

The presentation workspace exposes a source draft panel with local PDF/DOCX/TXT
extraction, preview and explicit save. Reuses the bounded Studio document decoder;
no raw file upload or model dispatch. A 40,000 character limit is enforced without
truncation. Scanned PDFs require a separate OCR workflow. Source updates use
owner-scoped manifest CAS; changed source clears selected render IDs but preserves
historical renders. Original file bytes and exact pagination are not retained.
The generate mode stores an empty source and a preference only; P05 implements
the actual content planning. A full multi-step editor and draft navigation guards
remain P09.

## P03a — reference storage

Adds migration 0103 and a private reference library per presentation. The internal
store accepts bounded PNG/JPEG chat-image attachments, verifies byte hashes,
deduplicates within a deck and includes assets in account export/deletion.
Provisional bounds: 12 images per deck, 1 MB per prepared reference, 64 MB per
owner. This is not a public upload endpoint or complete image decoder. Original
uploaded file fidelity is not promised; the prepared image bytes are retained.
Public upload/preview, reference selection in manifests, version binding and
public-web reference search follow separately. Do not fetch arbitrary image URLs
on the API server or treat search results as permission to copy protected content.

## P03b — reference intake and selection

Authenticated reference upload, local preview, library and explicit manifest selection
are wired to the existing presentation editor. Reuse browser preparation of PNG/JPEG;
server admission checks existing bounded attachment rules (header checks, not full decode).
Selections use optimistic version checks, remain intact on source edits and invalidate
current render selection when changed. Original reference bytes remain until deck/account
deletion, including for historical manifests. Search, model analysis, individual physical
reference deletion and unified editor state are not part of this slice.

## P03c — public reference discovery

Adds owner-scoped reference search using the configured internal SearxNG image category.
The user enters a query and may restrict results to Pinterest, Behance, Dribbble or
Instagram. Platform restrictions are enforced on result source hosts. Only the explicit
query is sent to search; no private source text or images. Results are source/image links,
not automatic imports or remote image previews. No arbitrary URL fetch or login bypass.
Users open and check a reference before uploading it through P03b. Provider/engine
availability and actual platform coverage require live deployment verification; search
failure is explicit. Automated model query planning, source provenance persistence and
safe remote image admission remain follow-up work.

## P03d1 — model-backed reference analysis

Adds an explicitly consented analysis start/status route using the existing GeneralChat
execution and accounting path. The current manifest and ordered selected reference hashes
bind an idempotent chat request; a changed manifest invalidates the status lookup. At most
two prepared images per call, matching the existing vision attachment boundary. Analysis
is a strict JSON proposal: approximate palette, typography, composition, imagery,
textures, style and uncertainty. Only a successful persisted model run with provider/model
provenance can yield a parsed result. A normal analysis chat and its attachments are
retained under the existing account privacy lifecycle. No separate unmetered provider call.
The caller must observe/start the existing chat run stream where inline execution is used.
UI, reviewed design persistence, multi-batch analysis, live vision and route regression
tests remain pending; this is not yet a complete Reference Engine.

## P03d2 — reviewed reference observations

Adds explicit model consent, canonical chat stream observation and proposal display.
Approval reads the successful model result server-side, checks the current manifest
and reference attachments, and stores the reviewed report with model/run/fingerprint
provenance as a new immutable manifest revision. Changed reference selection or source
invalidates the approved report; old manifest snapshots remain. Render selections
are cleared on approval. The editor uses one or two saved references per run.
Analysis is not yet a full design system; P04 consumes approved observations.
The analysis request can be reconnected during the mounted panel using the same
attempt ID. Durable UI recovery after navigation, multi-reference batching, visual
provider acceptance and browser tests remain open. No automatic paid model retries.

## P04a — structured design passport

A versioned optional design passport stores editable palette, typography, composition,
imagery, textures, style, density and instructions. The owner-scoped GET/PUT design route
uses manifest/deck CAS and preserves source/reference settings. It supplies a clearly
labeled local default or a deterministic editable proposal from approved reference
observations; neither is a new model generation. Source/reference changes or new approved
reference analysis invalidate the passport; historical versions remain. Changed design
clears selected renders. Existing manifests remain readable. Next: customization UI
and explicitly consented model-generated original design with reviewed output.

## P04b — manual customization panel

The existing editor exposes a design passport form with eight editable palette slots,
text style fields, density, ratio, quality and numbering. The local sample previews
only colors and ratio, with a heuristic contrast warning for the first two colors;
it is not a generated slide or a font/layout fidelity check. Explicit save uses
the existing versioned design endpoint; reload warns before replacing unsaved
settings and stale saves retain the local draft. Independent source/reference/design
panels still require manual refresh after another panel changes the manifest.
Unified navigation protection and AI-generated design remain subsequent work.

## P04c — original model design proposal

Adds explicit consent and a version-bound, idempotent GeneralChat design proposal.
Only the deck title, bounded slide-title outline, first 6000 source characters,
design brief, saved ratio and approved reference observations are included in the
prompt; raw reference images are not attached. The source excerpt may omit later
material, and that limitation is visible. A successful persisted model run must
yield a strict design passport JSON. The UI displays the model identity and proposal
before applying it to the editable local draft. Saving the passport remains a separate
manual action; no automatic adoption or image generation. Chat receipt/model provenance
stays in GeneralChat; saved manually edited passports do not certify model authorship.
The normal chat runtime remains in use, including its existing policy controls;
a dedicated tool-free execution profile, durable UI recovery and live acceptance
are not implemented here.

## P04d — natural-language design revision

The existing model proposal endpoint accepts an optional bounded revision request:
current editable passport, numbering, ratio, quality and a user instruction.
The exact revision input participates in the idempotent request fingerprint.
The model returns a strictly validated complete revised design, not executable
actions. UI displays changed fields and requires explicit apply followed by save.
A change to the local input disables adoption of an obsolete result. Multiple
iterations are possible through explicit new requests after applying a proposal.
This is iterative prompt-based revision, not a persistent separate dialogue;
no slide generation or automatic paid retry. Existing chat accounting remains.

## P05 — slide planner backend

A saved design passport is required. The plan is a versioned array in current deck
order, with title, exact body, speaker notes and distinct visual direction per slide.
A local starting point partitions the complete provided source without truncation;
if exact preservation is selected, the concatenated bodies must equal the source.
The model proposal path is explicitly consented, uses existing metered GeneralChat,
and is limited to 8 existing slides and 6000 source characters; larger plans require
manual editing or future batching. A proposal does not change the stored plan.
Changing content/design invalidates existing plans through the source/design routes.
The existing editor still determines the slide count. UI and generation binding
follow; no claim of automatic final slide layout or text fidelity in rendered images.

## P06 — image render candidates

The render API derives an idempotent request from the saved plan, design, slide,
native provider settings and reference hashes, verifies the media job fingerprint
before accepting a candidate, and stores the original verified media bytes.
No arbitrary URL or client-supplied image can be selected as a generated result.
Each dispatch requires explicit paid consent and acknowledgment of the provider's
native ratio; long design fields are visibly excerpted and require acknowledgment.
At most two reference images per request. Existing MediaService controls quotas,
emergency stop, account usage and serialization. Current provider sizes are 3:2
or 2:3, not native 16:9. Selected render adoption is manual; visual Critic and
export fit/crop are subsequent work. The original source plan is not evidence that
the model rendered its text correctly. Candidate receipts remain in the Media
gallery; duplicate byte storage and orphan candidates after a failed save are
bounded by existing quotas, with cleanup still pending.

## P07 — visual review gate

A consented, idempotent critic request attaches the exact verified candidate image
and the generation requirements to the existing vision runtime. Strict JSON verdict
requires text match, no issues and empty corrections for PASS; REVISE gives concrete
issues and corrective directions. Approval checks the saved critic receipt, model
provenance and current render binding, or requires an explicit manual review reason.
Review provenance is stored with selected renders. Model PASS is not deterministic OCR
or a guarantee of text fidelity. Images exceeding the existing 1 MB vision attachment
limit require explicit manual review until trusted normalization is implemented.
No automatic paid regeneration; user can start another candidate after updating
the plan. UI for review and correction follows. No production acceptance yet.

## P08 — image-first PPTX assembly

The owner-scoped export manifest requires all current slides to have selected,
reviewed render bytes. It supplies notes, size/hash and exact export ratio.
Browser assembly verifies each byte hash and rechecks the manifest version before
building a PPTX. A separate image-first assembler reuses the existing OOXML
skeleton and writes original image bytes without re-encoding, speaker notes and
one picture per slide. Contain preserves the entire image with possible margins;
crop fills the requested canvas by OOXML source cropping without stretching.
Explicit fit choice is required in the future UI. Maximum aggregate source
bytes 100 MiB; large exports need streaming optimization. Raster text is not
editable in PowerPoint. Existing editable native PPTX export remains unchanged.
Real Office/LibreOffice acceptance is pending.

## P09 — connected image-first workspace

The current editor adds a plan, image candidate, review and export workspace.
Users explicitly save a plan, request model suggestions, dispatch one image at a
time, inspect candidates, request Critic or manually approve, and export.
Generation and review use existing durable job/chat receipts; retries reuse the
same in-memory attempt after ambiguous requests. Existing source/reference/design
panels are retained and require manual refresh after changes. Slide count is
managed in the existing editor. This is a functional integration slice, not the
final visual redesign or complete draft navigation recovery. Batch generation,
background progress recovery, cancellation UI, end-to-end browser verification,
and direct per-slide correction with selective render retention remain pending.

## P10 — owner-mediated Work/STARS handoff

The existing verified Work presentation import is the shared boundary for
agent-produced text. Require completed Work, PASS, a published artifact and exact
owner/project/work/version/hash before preview/import. STARS completed reviewed
nodes with published JSON expose a link to the Work selector in Presentations.
The link only preselects identifiers; it grants no access, launches no model and
does not certify that a JSON file is a valid presentation. Existing parser and
explicit user review remain mandatory. Imported deck titles, both body/aside
columns and notes seed the image-first plan without additional model calls.
Agents cannot autonomously dispatch image jobs through this bridge. Dedicated
agent presentation tools, organization-level delivery and direct PPTX artifact
publication back to Work/STARS remain follow-up integration.

## P11 — bounded rendering and consistency

Keep approved images and review receipts for unchanged planned slides; changing
one slide no longer clears unrelated selections. Plan and render board carry a
content key excluding selections; the browser refuses to advance stale draft
versions across content changes. Export pins the reviewed board revision.
Render prompt budgets preserve title/body/direction and excerpt only long style
descriptions with explicit acknowledgment. Browser batch generation dispatches
up to ten missing candidates sequentially after explicit consent, never retries
failed candidates automatically and stops on errors or revision changes.
Stopping a batch prevents new requests; an already dispatched job may finish.
Batch control is local to the mounted workspace, not a durable unattended job.
Native size/provider quotas remain unchanged. Production performance/load tests,
streaming large archives and storage garbage collection remain pending.

## P12 — acceptance gate

A synthetic provider integration test covers the actual persisted plan -> paid
media admission -> idempotent job -> verified image -> model review receipt ->
manual/model selection -> export descriptor -> selective invalidation path.
It never uses live paid credentials. Browser acceptance exercises source,
passport and plan persistence and blocks implicit dispatch/export of incomplete
work. Existing editable export tests and image-first ZIP/byte tests remain.

Release must not be declared complete until all of these are confirmed on the
same final SHA: pinned formatter, monorepo typecheck/lint/tests, API identity
boundary, browser acceptance, migration rehearsal/rollback, live provider
render/vision acceptance with explicit account budget, actual PowerPoint
opening (contain and crop), account export/deletion and performance checks.
Current native aspect ratio mismatch, 1 MB vision limit, reference import and
batching, independent panel navigation recovery, tool-free model isolation,
agent autonomous execution/back-publication, large archive streaming and
garbage collection are known limitations; do not describe them as closed.
Temporary diagnostics must be removed before promotion. No main merge or
deployment is authorized by this document.

## Live model smoke (operator-controlled)

Run `node scripts/presentation-v2-live-acceptance.mjs --confirm-live-paid-presentations`
only on an isolated, authenticated test instance of the acceptance branch. Set
`KOSMORA_PRESENTATION_LIVE_CONFIRM=RUN_SIX_BOUNDED_REQUESTS`, `COSMORA_API_ORIGIN`
(loopback only), `COSMORA_OWNER_SESSION_TOKEN` through the local secure session,
and `COSMORA_ACCEPTANCE_DIR` to a new absolute private directory. Do not paste
credentials into chat or logs. The script dispatches at most six planned requests,
requires a real no-mock single-attempt runtime, verifies model/job receipts and
image hashes, and stops without retries on failure. The synthetic two-slide deck,
model proposals, images and critic reports remain for inspection. It does not
claim human review, approve candidates, or publish a PPTX automatically. Open the
created project in the browser, review both candidates and the critic results,
then explicitly approve/export and verify in PowerPoint. A fresh test instance
and actual provider spend are operator responsibilities. This is a new harness,
not evidence of an executed live model run.
