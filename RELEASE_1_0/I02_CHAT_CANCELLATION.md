# I02 — Chat cancellation evidence

The existing live AI/Work harness covers two completed chat requests, streaming,
attachment/context readback and usage reconciliation. It does not cover cancellation
after the first model delta. The separate cancellation probe adds that missing
scenario without changing the existing five-request admission.

Run only against an isolated, approved staging deployment with the exact source
and build verified independently, an authenticated disposable owner, configured
non-mock route, disabled mock fallback, single attempt, and an operator-approved
budget covering one extra generation. The script enforces an output cap of at
most 2000 tokens; this is not a monetary spending guarantee.

Set the following environment variables in the operator's secure environment:

- `COSMORA_CHAT_CANCEL_ACCEPTANCE=RUN_ONE_BOUNDED_CHAT_CANCELLATION`
- `COSMORA_CANDIDATE_SHA`: exact 40-character source SHA, independently verified
- `COSMORA_APPROVAL_REF`: sanitized operator approval reference
- `COSMORA_OWNER_SESSION_TOKEN`: disposable owner's session, never commit it
- `COSMORA_ACCEPTANCE_DIR`: absolute, previously nonexistent receipt directory
- `COSMORA_API_ORIGIN`: optional loopback HTTP API origin

Execute `node scripts/i02-chat-cancellation.mjs` only after admission. The probe
requires a nonempty streamed delta, one acknowledged cancellation, the matching
terminal SSE event and exactly one persisted cancelled assistant message. A
completion race is a failed observation, not an automatic retry. An uncertain
dispatch or cancellation needs explicit operator reconciliation. The local
receipt contains no session token or model response.

The fixture tests do not contact providers or certify live cancellation.
Provider-side abort and final ledger reconciliation require independent staging
evidence. The candidate SHA in this receipt is operator-asserted, not runtime
attestation. I02 remains blocked until real staged evidence and usage are
verified. No production deployment or spending is authorized by this change.
