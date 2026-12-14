# E05–E08 — Existing providers, Search and Studio

Base: E01–E04, 01a86dc9a8a6ef9633206950babbade93418a9d3. No new credentials, no paid requests, no deployment.

- E05: check registry evidence expiry for each new route selection. Keep the existing primary and registered protocols. New suppliers remain disabled until authorized discovery and keys are available.
- E06: optional WEB_SEARCH_ENGINE_FALLBACK=true retries read-only general search once with the fixed DuckDuckGo engine through the existing SearXNG instance. Same deadline, no arbitrary URLs, no fallback after cancellation or on an explicit engine/image search. This is not an independent search provider.
- E07: owner-only GET /api/v1/studio/provider-status reports text and vision route eligibility, Search configuration and image configuration. This is local preflight, not end-to-end availability of every Studio module. Existing native Studio pipelines are preserved.
- E08: distinguish image generation from reference/editing availability; explicit image and Studio commands cancel a job even if an owner hook aborts while admitting it. Paid consent, budget, immutable asset provenance and existing provider origin restrictions remain intact.

The existing current primary provider is used by the existing model runtime. API keys are not retrieved, copied or changed in this slice. Media still requires its separately enabled consent/configuration gate; reusing the text credential requires the existing explicit same-origin option.

Targeted and full CI run on the exact candidate. Live text, search and media acceptance must use a separately authorized environment. The full Studio UI preflight integration, extra provider adapters, independent search provider and live image quality/character consistency remain open. No mock is presented as a live result.
