# Native integrations and MCP tool calls

Scope and research: [dated comparison](../product/INTEGRATIONS_PARITY_2026-11-29_RU.md).
This delivery does not assert parity with the full ChatGPT marketplace or live acceptance.

## Configuration

Set server-only configuration; never place credentials in a descriptor, browser,
chat prompt, URL, repository or a user's tool arguments.

`KOSMORA_SERVICE_CONNECTIONS_JSON` is a JSON array of:

```json
[
  {
    "service": "gmail",
    "project_id": "the-owned-project-id",
    "owner_id": "the-owner-id",
    "token_env": "KOSMORA_SERVICE_TOKEN_GMAIL"
  }
]
```

Supply the named environment variable through the deployment's secret mechanism.
No actual credential is shown here. Supported service IDs: `gmail`,
`google-calendar`, `outlook-mail`, `outlook-calendar`, `slack`, `notion`.
Only delegated/current-account tokens are supported, not Microsoft application
permissions. Every entry has exactly these four fields; duplicates and malformed
entries disable the set. Each service has one account per owner/project in this
version. At most 24 entries. Restart configuration after adding/removing a grant.
Increase `KOSMORA_SERVICES_REVISION` when changing account/access so old receipts
cannot be reused as evidence for the new account. Refresh tokens and self-service
OAuth are not implemented; expired tokens require operator renewal.

For the existing MCP pilot, additionally set:

```json
[
  { "name": "search", "kind": "read" },
  { "name": "create_task", "kind": "write" }
]
```

in `KOSMORA_MCP_TOOLS_JSON`. Existing `KOSMORA_MCP_URL`, `KOSMORA_MCP_PROJECT`,
`KOSMORA_MCP_OWNER`, optional server-side `KOSMORA_MCP_BEARER` remain unchanged.
The names must match the server's tools. The operator, not remote annotations,
classifies read/write. Invalid/duplicate configuration disables the pilot;
an empty allowlist leaves discovery/document import working without generic calls.
This is actual JSON-RPC `tools/call`, not the legacy HTTP helper's path convention.
The MCP endpoint is deployment-controlled; existing hostname checks are not DNS
pinning and must not be advertised as a complete network-isolation solution.

## Routes and operations

- `GET /api/v1/projects/:projectId/integrations/services`: configured operations,
  no credentials, no provider request, no claim of successful provider login.
- `POST /api/v1/projects/:projectId/integrations/services/:serviceId/tools/:operationId/call`:
  `{ "request_id": "UUID", "arguments": {} }`.
- MCP status includes `approved_tools`; generic call path is
  `POST /api/v1/projects/:projectId/integrations/mcp/tools/:toolId/call` with the same envelope.

Native arguments:

| Service / operation     | JSON arguments                                            |
| ----------------------- | --------------------------------------------------------- |
| Gmail / search          | `query` required; `cursor` optional                       |
| Gmail / read            | `id` required (from search)                               |
| Google Calendar / list  | optional `query`, RFC3339 `time_min`/`time_max`, `cursor` |
| Outlook Mail / search   | `query` required                                          |
| Outlook Mail / read     | `id` required                                             |
| Outlook Calendar / list | `{}`                                                      |
| Slack / search          | `query` required; `cursor` optional                       |
| Notion / search         | `query` required; `cursor` optional                       |

Native adapters fetch only one page (20 results) with fixed official endpoints.
Google/Slack/Notion cursors remain opaque strings; arbitrary nextLink URLs are
not followed. Gmail read returns the API payload, including MIME/base64 data;
attachments are not fetched. Notion search is title search, not page-body search.
All responses are private and go through the existing policy operation store.
Revoking a provider token does not erase old local operation receipts; retention
and owner erasure remain governed by existing project privacy controls.

## Execution guarantees and limits

Owner/project isolation, exact origin, active owner and emergency stop checks
precede transport calls. Existing GuardedToolRuntime handles capabilities,
confirmation, durable reservation, replay and uncertain outcomes. Same UUID with
changed arguments pauses due to conflicting intent; reordered JSON object keys
are equivalent. Arrays retain order. A transport failure is RECOVERY_REQUIRED,
not proof of success. There are no background retries of write operations.
Cancellation of a browser request cannot undo a remote write.

Calls require the existing `integration.private.use` and project-read capability;
MCP write tools also require workspace-write and external-communication
capabilities. The policy profile determines confirmation. Do not mark a tool
read-only if it can cause side effects. Existing project ACL and grants are not
replaced by knowing a tool name.

MCP response bound: 64 KiB, input 16 KiB UTF-8; native response bound: 256 KiB
while streaming. Native/MCP timeouts: 10 seconds. Redirects fail. No additional
provider SDK or runtime dependency was added. Native credentials remain in
closures and matching credential text is rejected in returned data.

The Integrations surface now provides an explicit manual operation runner.
Pending request fingerprints/UUIDs survive reload in sessionStorage; request
contents do not. Press New operation only for an intentionally new request.
An executed result can explicitly be attached to a new chat draft, retaining
project/source/operation metadata. It does not send a model request by itself.
Oversized results are rejected by the existing attachment validator, not silently
truncated. This manual transfer is not automatic model tool orchestration.
Using these tools automatically from a model's conversation planner remains a
separate unimplemented item, as do self-service OAuth and most catalog adapters.

## Acceptance

Focused API tests cover all eight native operations, disabled/malformed configs,
fixed hosts, input validation, no automatic retries, response bound, policy,
cross-project access, idempotency conflict and stop. MCP tests cover real protocol
envelopes, tool allowlist, result validation and replay. HTTP regressions cover
case-insensitive credential-header removal, credentials in URLs and UTF-8 bytes.
Browser scenarios cover MCP confirmation/reload replay, native explicit calls,
escaped external text/mobile overflow and planned catalog honesty.

Live provider authorizations, actual private messages/calendars, VPS deploy and
automatic model orchestration were not exercised. CI results must be tied to
the exact PR SHA; unit fixtures do not establish those live outcomes.

Local focused result: 41 API tests (4 files) and 5 HTTP runtime tests passed;
the added MCP credential-echo regression also passed (7 MCP cases in the final run).
API/web typechecks passed before final UI transfer wiring; CI is the final gate
for the full delivery and workspace dependency graph. No new dependency or
database migration is required.
