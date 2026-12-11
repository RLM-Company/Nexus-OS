# E09–E12 — Integrations and scoped MCP pool

No additional credentials or external actions. Existing integrations and grants remain in place.

- E09: Drive disconnect is single-flight; connecting during old grant revocation is blocked. A disconnected Drive connector no longer lists local source metadata as connected Drive data.
- E10: GitHub connector validates the configured token owner before dispatch and rechecks owner/project lifecycle and stop policy through the existing read scope. No real draft PR is created by this slice.
- E11: service OAuth privacy quiescence waits for the selected owner's refresh and finish operations, not unrelated owners. Existing local disconnect and read/write contracts remain unchanged.
- E12: optional operator-configured MCP pool, up to four servers in one existing owner/project scope, up to 32 approved tools in total. Tool names and IDs are namespaced; credentials are separate env references. Existing shared policy and confirmation gates still apply. Legacy single-server document import remains unchanged. HTTP base queries, ambiguous path prefixes and additional rewrite headers are rejected.

Example pool metadata (not activated): KOSMORA_MCP_SERVERS_JSON is a JSON array with objects containing id, url, tools and optional bearer_env. Each bearer_env must name a separate KOSMORA_MCP_SERVER_KEY_* environment variable. Set KOSMORA_MCP_PROJECT and KOSMORA_MCP_OWNER. Do not mix the legacy single-server settings with pool configuration. No user-supplied endpoints or arbitrary tool execution.

Per-server user OAuth, independent connection management, multi-project pooling and document import in pool mode are not delivered. Live Google, GitHub, service OAuth and MCP roundtrips remain separate owner-approved acceptance. No new tokens are provisioned; no mock is presented as live.
