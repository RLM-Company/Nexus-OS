# Documents V2 D03b4b3 — opt-in runtime

The server now configures Documents V2 only when explicitly enabled. All three operator settings (private executor URL, secret file, immutable reader image ID) are required to activate the queue. A bounded two-slot polling loop starts after the API listens and drains on preClose. Privacy uses the same worker. Partial configuration fails closed; no automatic recovery of ambiguous running claims.

The staging-only Compose override requires a dedicated reader-only Docker daemon socket and pinned images. The sidecar removes labelled orphan containers on startup only under the operator's exclusive-sidecar deployment guarantee. Never run multiple sidecars on one daemon. Shutdown stops admissions and drains active requests. Old database claims still require explicit exclusive offline recovery via DocumentJobStore.recoverAfterExclusiveRestart after all workers are stopped and all reader containers are confirmed gone. Do not blindly clear them on API restart.

The per-page reader remains capped at 20 MB/2000 PDF pages; TXT/CSV 2 MB; DOCX main body only. No real Docker or OCR integration run is claimed. CI, formatter, security acceptance and load profiling remain mandatory before enabling production. Added a distinct key for each presentation workspace sibling to address a reproduced duplicate React-key/browser regression.
