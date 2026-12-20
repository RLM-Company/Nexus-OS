# Product backlog — Stars & Studio

Priority is relative to the attached FINAL PUSH scope. Update status only with evidence.

## P0 — Stars lifecycle and safe execution

- [x] A01.1 Add safe agent duplication with fresh identities and no copied history/memory/budget.
- [ ] A01.2 Add reversible archive/restore without reviving immutable retired tombstones.
- [ ] A01.3 Implement server-side transfer of unstarted tasks to a replacement assignment with CAS, audit event and preserved historical plan.
- [ ] A01.4 Define safe handling for running work: stop/quiesce old lease, prove no duplicate external side effects, then transfer or require owner intervention.
- [ ] A01.5 Retire/delete flow must surface unfinished work and require explicit disposition before retirement.
- [ ] A01.6 Add owner-visible history/configuration revision view and recovery path.
- [ ] A11.1 Obtain the shared runtime contract for local/cloud status, start, stop, handoff and recovery.
- [ ] A12.1 Integrate agent coordination with the shared Computer Use lease and exclusive physical input lock.

## P1 — Stars agent system

- [ ] A02.1 Audit and implement preferred language, work schedule and server-persisted visual identity where supported.
- [ ] A02.2 Separate skill labels from executable tool grants; ensure every tool is server-authorized.
- [ ] A03.1 Add nested hierarchy property tests and cross-business isolation acceptance.
- [ ] A04.1 Run the full multi-agent mission scenario through dispatch, handoff, critique and final artifact verification.
- [ ] A05.1 Bound subagent depth, fan-out, repeated task fingerprints and concurrent resource use.
- [ ] A06.1 Verify all chat room types, mentions, replies, attachments, search, pinning and receipt semantics.
- [ ] A07.1 Verify conference turns, disagreements, voting, minutes, follow-up tasks and hard stop limits.
- [ ] A08.1 Verify critic rubrics against real artifact bytes, citations and deliberately bad outputs.
- [ ] A09.1 Test each permission category independently, including deny/revoke during execution.
- [ ] A10.1 Test scheduled/event triggers, opt-out, missed deadlines, duplicate delivery and recovery.
- [ ] B.1 Test keyboard operation, touch/trackpad, reduced motion, saved layout, list alternative and mobile view.
- [ ] B.2 Replace purely decorative manual links with explicit, non-escalating collaboration/dependency semantics or clearly label them as visual notes.
- [ ] C.1 Complete two-account collaboration acceptance, including concurrent edits and revocation.

## P1 — Studio and product experience (audit before changing)

- [ ] D.1 Image Studio: provider capability matrix, reference handling, editing support, retry/cancel and no duplicate billing.
- [ ] E.1 Gallery: single artifact identity across chats, Work, Stars, Studio and projects.
- [ ] F.1 Sites: create/edit/preview/history/restore/export and isolated preview acceptance.
- [ ] G.1 Games: 2D/3D project editing, Godot runtime, scenes/assets, error repair and export.
- [ ] H.1 Forma: license, integration, editor operations, save/restore and handoff to Games.
- [ ] I.1 Documents: editor from scratch, formatting, autosave, history and independently opened DOCX/PDF.
- [ ] J.1 Tables: formula evaluation, typed data, charts, import/export and preview of AI changes.
- [ ] K.1 Presentations: editable PPTX, overflow checks, notes, media and export validation.
- [ ] L.1 File analysis: mixed archives, OCR, coverage reporting, provenance and partial-failure handling.
- [ ] M.1 Deep Research: source discovery, opening, citation verification, contradiction handling and export.
- [ ] N.1 Verify artifact handoff between every required pair of modules without manual download/re-upload.
- [ ] O.1 Verify performance, accessibility, responsive behavior and existing Orbit boundaries.

## P2 — Release evidence

- [ ] Keep all product claims linked to a commit, test run, artifact or explicit external blocker.
- [ ] Re-run the full relevant CI after every final integration update.
- [ ] Capture rendered screenshots/traces for desktop and mobile UI changes.
- [ ] Prepare the handoff to the shared-runtime executor; do not deploy or merge.
