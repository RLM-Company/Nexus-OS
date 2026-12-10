# Documents 2.0 — release candidate D13

Base: integration/kosmora-studio-image-release (c0d34abd).

This branch consolidates Documents 2.0 D01–D12: isolated ingestion, immutable page/quote provenance, template-based creation, generation, editor, formatting, images, measured pagination, recovery, native editable DOCX/TXT and browser print/PDF, source library, bounded comparison/critique, protected find/replace and large export regression.

## Evidence at candidate preparation

- D08 09ba4ac9: targeted Documents diagnostics, Browser acceptance and Code sandbox isolation passed; full quality gate failed on formatting.
- D09–D10 78e44aac: TypeScript and 60 targeted core/database/API/web tests passed; ESLint reported one unnecessary assertion.
- D11–D12 c869b79d: TypeScript and 65 targeted core/database/API/web tests passed; the same inherited ESLint failure remained. Reader tests passed.
- The candidate commits the pinned formatter output for all 18 reported files and removes the identified assertion. A new complete CI run is required; prior results are not acceptance of the candidate.

## Remaining release gates

- Standard monorepo CI, browser acceptance and code sandbox must pass on the final candidate.
- Dedicated real Word/LibreOffice interoperability and visual pagination acceptance, including wrapped images and page chrome.
- Verify isolated PDF/DOCX reader deployment and owner lifecycle/retention operations on the target environment.
- Authorized real-model requests with budget and cancellation receipts, no paid calls in this change.
- Semantic retrieval over the entire corpus and exhaustive large-source review are not implemented; D09 comparison and critique operate on explicit bounded page/block ranges.
- Offline automatic recovery, general floating-image layout parity, and a direct server PDF renderer are not claimed. A browser print workflow is available.

No deployment, feature activation, main merge, or release-ready assertion. Keep all existing isolation, identity, quota, consent, emergency-stop and privacy gates enabled.
