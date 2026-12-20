# Integration requirements for the shared-runtime executor

This file records cross-boundary requirements; it does not authorize this branch to rewrite shared infrastructure.

## Stars runtime

The current user-facing runtime status reports local execution unavailable, cloud execution unavailable and handoff disabled. The product UI must remain honest until the shared runtime supplies a confirmed capability.

Required contract for Stars:

- Read current local/cloud runner registration and health.
- Start, pause, cancel and resume a task with an idempotency key.
- Return stable execution ID, owner, task/graph ID, environment ID, lease ID, state and timestamps.
- Report whether execution is local, cloud or transferred.
- Support transfer preparation, explicit owner confirmation, old-lease quiescence, new-lease activation and recovery after interruption.
- Reject duplicate execution and stale versions.
- Surface permission denial, unavailable runner, lease expiry and partial completion distinctly.
- Never treat increased autonomy as a grant for computer input, code execution or external publication.

## Computer Use

- Coordinate multiple agents against separate applications/documents where supported.
- Enforce one exclusive lock for physical mouse/keyboard input.
- Preserve application/window/tab/file ownership and conflict state.
- Release or revoke the lease on cancellation, timeout, access revocation and client disconnect.
- Provide a verifiable execution receipt for the Stars activity stream.

## Browser and integrations

- Use the shared browser runtime and existing OAuth/HTTP/MCP connectors.
- Return only scoped, authorized artifact references.
- Do not introduce a second browser, OAuth or integration permission system in Stars.

## Handoff expectations

The shared-runtime executor should report exact API schemas, implementation SHA, tests and known limitations. Product UI will integrate against those contracts and must not invent runtime status or simulate success.
