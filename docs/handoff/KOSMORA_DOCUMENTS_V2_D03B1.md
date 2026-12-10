# Documents V2 D03b1 — immutable original upload storage

Internal SQLite boundary only. Fixed 1 MB chunks (except final chunk), declared-size reservation, tenant/project quota, idempotent create and chunk retry, contiguous offsets, per-chunk SHA-256 and full original SHA-256. Sealing validates magic for PDF/DOCX and streaming UTF-8 for TXT/CSV. Magic is not full format validation; the trusted reader must reject malformed containers. Original iteration verifies integrity before handing data to extraction. Incomplete sessions may be cancelled; sealed originals are immutable in the store.

The 100 MB file, 250 MB project and 500 MB owner limits are initial defensive storage ceilings, not enabled public upload limits. The legacy 20 MB route remains unchanged. No public API or production caller is connected in this slice. No OCR or actual PDF acceptance is claimed. Tests use synthetic bytes and reopen a store instance, not a process restart.

Before enabling this store: privacy export/delete (including partial uploads), abandoned-session cleanup, authenticated chunk routes and real reader/OCR adapter, durable per-page checkpoints and source-bound provenance, real file/restart acceptance. Do not equate sealed with parsed or indexed with reviewed.
