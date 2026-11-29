# Integration contracts

- Additive task view fields: project_id, work_id, execution_status, error_code,
  files{name,bytes,sha256,download_url}. The five public statuses are retained.
- New task submissions require an existing project_id. A request without it fails
  explicitly; old rows remain readable. Existing legacy idempotency IDs are retained
  within their original key. Nonempty files fail explicitly until reference binding exists.
- GET tasks/:taskId/files/:fileName requires tasks.read + files.read; downloads are
  verified attachments. GET tasks/:taskId/usage requires tasks.read and projects
  canonical ledger receipts, preserving null unknown usage.
- DeveloperTaskRuntime owns durable admission/projection only. The existing Work
  coordinator must be started by the server. No approval endpoint is added for keys.
- Lifecycle: app onReady starts the projection timer; onClose stops it. Key expiry,
  revoke and owner fencing are checked by the bridge; Work owns cancellation/leases.
- Shared files: app.ts (wiring only), contracts/developer-api.ts (additive output),
  db/developer-api-store.ts and migrations journal (0084). No lockfile change.
- New bindings cascade when developer task rows are deleted. Owner/project access
  is checked on all scoped reads; a deleted project is not exposed through task APIs.
