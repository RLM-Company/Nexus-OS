# E13–E14 — Agent integration and consolidated acceptance

E13 aligns queued/background Manager project chat with the existing guarded service tools in synchronous project chat. Only already-enabled project reads are exposed. Every intermediate model turn is committed to both project usage and owner budget before the next request. Confidential model requests do not receive private integration tools; revoked access fences the stream and tool handoff. Duplicate tool names fail closed.

Autonomous Work DAG, STARS, and Research do not inherit chat OAuth consent. They retain their existing separate execution boundaries. Per-agent connector delegation, private research sources, and remote execution remain open. No automatic external write or new grant is introduced.

E14 runs the accumulated E tests on one exact candidate: config, model gateway, connection guards, search, Studio/media, Google Drive, GitHub, service OAuth, MCP, HTTP, identity and background Manager. This verifies fixture contracts, not actual external availability.

## Release gate

- Existing primary MODEL settings stay unchanged.
- No new credentials, paid request or external service mutation.
- Dedicated E acceptance and full monorepo CI must pass on the same SHA.
- Independent review and live scoped acceptance remain required before release.
- Admin GUI, live provider matrix, per-server MCP lifecycle, and agent-specific delegation remain tracked in the earlier E notes.
- No merge to main, deployment, or live readiness claim in this slice.
