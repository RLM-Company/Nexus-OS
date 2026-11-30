import { parseConnectorDescriptor, type ConnectorDescriptor } from "@cosmora/contracts";

/**
 * Descriptor-only adapters for the first three vetted integrations.
 *
 * These are documentation of operations that already exist in the codebase;
 * they deliberately do NOT contain transports, tokens, endpoints or URLs. The
 * existing implementations keep owning their own auth and token stores:
 *  - GitHub: apps/api/src/github-integration.ts (+ issues/routes)
 *  - Google Drive: apps/api/src/cloud-storage/*
 *  - Office: computer-control workspace (native DOCX/XLSX/PPTX bytes)
 *
 * W05 (KOSMORA_KOSWORK_FEATURE_PROPOSAL_RU.md): first integrations are agreed
 * with the owner. Approved 2026-11-15: GitHub / Drive / Office, registry only,
 * no new device/data grants and no UI change.
 */

const github: ConnectorDescriptor = parseConnectorDescriptor({
  id: "github",
  version: 1,
  app: "GitHub",
  implementation: "apps/api/src/github-integration.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "read_file",
      kind: "read",
      summary: "Read a repository file inside the owner-bound workspace scope.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["bytes.sha256", "fresh_observation"]
    },
    {
      id: "prepare_draft",
      kind: "write",
      summary: "Prepare a change and create a draft PR after owner confirmation.",
      capability_ids: ["workspace.write", "integration.private.use", "external.communicate"],
      result_checks: ["version", "fresh_observation"]
    }
  ]
});

const drive: ConnectorDescriptor = parseConnectorDescriptor({
  id: "google-drive",
  version: 1,
  app: "Google Drive",
  implementation: "apps/api/src/cloud-storage/google-drive-connection.ts",
  auth_kind: "oauth.pkce",
  state: "not_connected",
  operations: [
    {
      id: "list_sources",
      kind: "read",
      summary: "List permitted Drive sources for project context.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    },
    {
      id: "restore_backup",
      kind: "write",
      summary: "Restore a permitted backup after an explicit owner decision.",
      capability_ids: ["workspace.write", "integration.private.use"],
      result_checks: ["bytes.sha256", "version"]
    }
  ]
});

const office: ConnectorDescriptor = parseConnectorDescriptor({
  id: "office",
  version: 1,
  app: "Office",
  implementation: "apps/api/src/computer-control/workspace",
  auth_kind: "computer.control",
  state: "not_connected",
  operations: [
    {
      id: "read_document",
      kind: "read",
      summary: "Read a permitted Office document from the workspace folder.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["bytes.sha256", "fresh_observation"]
    },
    {
      id: "write_document",
      kind: "write",
      summary: "Create a native Office document and confirm the written bytes.",
      capability_ids: ["workspace.write", "integration.private.use"],
      result_checks: ["bytes.sha256", "version"]
    }
  ]
});

/** User-compatible HTTP API: descriptor only; transport is injected by the
 * server for an owner-approved base URL. No endpoint or credential is stored here. */
const httpApi: ConnectorDescriptor = parseConnectorDescriptor({
  id: "http-api",
  version: 1,
  app: "Compatible HTTP API",
  implementation: "packages/tool-runtime/src/http-connector.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "call",
      kind: "read",
      summary: "Call an allowlisted endpoint through the guarded runtime.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    }
  ]
});

/** Fixture-safe Calendar contract. A real OAuth/calendar transport is not
 * present in this base; descriptor never claims a connection. */
const calendarFixture: ConnectorDescriptor = parseConnectorDescriptor({
  id: "calendar-fixture",
  version: 1,
  app: "Calendar (test contour)",
  implementation: "packages/tool-runtime/src/fixture-service-adapters.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "read_events",
      kind: "read",
      summary: "Read events from a controlled test calendar through the guarded runtime.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    },
    {
      id: "prepare_change",
      kind: "write",
      summary: "Prepare an event change; execution requires owner confirmation.",
      capability_ids: ["integration.private.use", "external.communicate"],
      result_checks: ["version"]
    }
  ]
});

/** Fixture-safe Mail contract. Sending is separated from preparation. */
const mailFixture: ConnectorDescriptor = parseConnectorDescriptor({
  id: "mail-fixture",
  version: 1,
  app: "Mail (test contour)",
  implementation: "packages/tool-runtime/src/fixture-service-adapters.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "read_messages",
      kind: "read",
      summary: "Read messages from a controlled test mailbox through the guarded runtime.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    },
    {
      id: "prepare_send",
      kind: "write",
      summary: "Prepare a message; sending requires owner confirmation.",
      capability_ids: ["integration.private.use", "external.communicate"],
      result_checks: ["version"]
    }
  ]
});

/** Real Google Mail (Gmail API v1) connector; transport lives in
 * apps/api/src/cloud-storage/google-mail-calendar-service.ts and is bound only
 * when the owner enabled KOSMORA_GOOGLE_SERVICES_ENABLED with valid OAuth and
 * encryption configuration. Sends go only to the designated test recipient. */
const googleGmail: ConnectorDescriptor = parseConnectorDescriptor({
  id: "google-gmail",
  version: 1,
  app: "Google Mail (Gmail)",
  implementation: "apps/api/src/cloud-storage/google-mail-calendar-service.ts",
  auth_kind: "oauth.pkce",
  state: "not_connected",
  operations: [
    {
      id: "read_messages",
      kind: "read",
      summary: "Read recent message metadata from the connected Gmail account.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    },
    {
      id: "send_message",
      kind: "write",
      summary: "Send the reviewed draft to the designated test recipient after owner confirmation.",
      capability_ids: ["integration.private.use", "external.communicate"],
      result_checks: ["version", "fresh_observation"]
    }
  ]
});

/** Real Google Calendar (Calendar API v3) connector; same lifecycle. */
const googleCalendar: ConnectorDescriptor = parseConnectorDescriptor({
  id: "google-calendar",
  version: 1,
  app: "Google Calendar",
  implementation: "apps/api/src/cloud-storage/google-mail-calendar-service.ts",
  auth_kind: "oauth.pkce",
  state: "not_connected",
  operations: [
    {
      id: "read_events",
      kind: "read",
      summary: "Read upcoming events from the connected primary calendar.",
      capability_ids: ["context.project.read", "integration.private.use"],
      result_checks: ["fresh_observation"]
    },
    {
      id: "create_event",
      kind: "write",
      summary: "Create the reviewed test event after owner confirmation and verify by readback.",
      capability_ids: ["integration.private.use", "external.communicate"],
      result_checks: ["version", "fresh_observation"]
    }
  ]
});

/** Real OAuth-backed service connectors. Registered and transport-bound only
 * when the owner enabled the Google services runtime; the descriptor itself
 * never claims a connection and holds no endpoints, tokens or secrets. */
export const REAL_SERVICE_CONNECTORS: readonly ConnectorDescriptor[] = Object.freeze([
  googleGmail,
  googleCalendar
]);

/** Frozen, validated first-slice catalog; never pretend a grant is connected. */
export const FIRST_SLICE_CONNECTORS: readonly ConnectorDescriptor[] = Object.freeze([
  github,
  drive,
  office,
  httpApi
]);

/** Explicit test injection only; never part of the production catalog. */
export const FIXTURE_SERVICE_CONNECTORS: readonly ConnectorDescriptor[] = Object.freeze([
  calendarFixture,
  mailFixture
]);
