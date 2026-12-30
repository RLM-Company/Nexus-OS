import { createHash } from "node:crypto";
import { parseConnectorDescriptor } from "@cosmora/contracts";
import {
  catalogReads,
  catalogRequest,
  catalogResult,
  validBotToken
} from "./integrations/catalog-reads.js";

/** Native APIs, deliberately separate from ChatGPT's private app connections. */
const definitions = [
  { id: "gmail", app: "Gmail", operations: ["search", "read"] },
  { id: "google-calendar", app: "Google Calendar", operations: ["list"] },
  { id: "outlook-mail", app: "Outlook Mail", operations: ["search", "read"] },
  { id: "outlook-calendar", app: "Outlook Calendar", operations: ["list"] },
  { id: "slack", app: "Slack", operations: ["search"] },
  { id: "notion", app: "Notion", operations: ["search"] },
  ...catalogReads
] as const;
export type ServiceId = (typeof definitions)[number]["id"];
export const SERVICE_CONNECTORS = definitions.map((service) =>
  parseConnectorDescriptor({
    id: service.id,
    app: service.app,
    version: 1,
    implementation: "apps/api/src/service-integrations.ts",
    auth_kind: "server.token",
    state: "not_connected",
    operations: service.operations.map((id) => ({
      id,
      kind: "read",
      summary: `${service.app}: ${id}`,
      capability_ids: ["integration.private.use", "context.project.read"],
      result_checks: ["fresh_observation"]
    }))
  })
);

export interface ServiceConnection {
  service: ServiceId;
  projectId: string;
  ownerId: string;
  revision: string;
  execute(operation: string, input: unknown): Promise<Record<string, unknown>>;
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("SERVICE_INVALID_INPUT");
  return value as Record<string, unknown>;
};
function argument(
  input: Record<string, unknown>,
  name: string,
  required = false,
  max = 1000
): string | undefined {
  const value = input[name];
  if (value === undefined && !required) return;
  if (typeof value !== "string" || value.length > max || !value.trim() || /[\p{Cc}]/u.test(value))
    throw Error("SERVICE_INVALID_INPUT");
  return value;
}
function argumentsFor(value: unknown, names: string[]): Record<string, unknown> {
  const input = object(value);
  if (Object.keys(input).some((key) => !names.includes(key))) throw Error("SERVICE_INVALID_INPUT");
  return input;
}
function url(base: string, values: Record<string, string | undefined>): URL {
  const target = new URL(base);
  for (const [key, value] of Object.entries(values))
    if (value !== undefined) target.searchParams.set(key, value);
  return target;
}
function resource(input: Record<string, unknown>): string {
  const value = argument(input, "id", true, 256)!;
  if (!/^[A-Za-z0-9_=.-]+$/u.test(value) || value === "." || value === "..")
    throw Error("SERVICE_INVALID_INPUT");
  return encodeURIComponent(value);
}

/** URL, method and scopes are not model-controlled. One bounded page, no hidden fan-out. */
export function operationRequest(
  service: ServiceId,
  operation: string,
  value: unknown
): { url: URL; body?: string; headers?: Record<string, string> } {
  const catalog = catalogRequest(service, operation, object(value));
  if (catalog) return catalog;
  if (service === "gmail") {
    if (operation === "read")
      return {
        url: url(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${resource(argumentsFor(value, ["id"]))}`,
          { format: "full" }
        )
      };
    const input = argumentsFor(value, ["query", "cursor"]);
    return {
      url: url("https://gmail.googleapis.com/gmail/v1/users/me/messages", {
        q: argument(input, "query", true),
        pageToken: argument(input, "cursor", false, 2048),
        maxResults: "20"
      })
    };
  }
  if (service === "google-calendar") {
    const input = argumentsFor(value, ["query", "time_min", "time_max", "cursor"]);
    const min = argument(input, "time_min"),
      max = argument(input, "time_max");
    for (const date of [min, max])
      if (
        date &&
        (!/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/u.test(date) ||
          !Number.isFinite(Date.parse(date)))
      )
        throw Error("SERVICE_INVALID_INPUT");
    if (min && max && Date.parse(min) >= Date.parse(max)) throw Error("SERVICE_INVALID_INPUT");
    return {
      url: url("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
        q: argument(input, "query"),
        timeMin: min,
        timeMax: max,
        pageToken: argument(input, "cursor", false, 2048),
        maxResults: "20",
        singleEvents: "true",
        orderBy: "startTime"
      })
    };
  }
  if (service === "outlook-mail") {
    if (operation === "read")
      return {
        url: url(
          `https://graph.microsoft.com/v1.0/me/messages/${resource(argumentsFor(value, ["id"]))}`,
          { $select: "id,subject,from,receivedDateTime,body,webLink" }
        ),
        headers: { Prefer: 'outlook.body-content-type="text"' }
      };
    const input = argumentsFor(value, ["query"]),
      query = argument(input, "query", true)!;
    return {
      url: url("https://graph.microsoft.com/v1.0/me/messages", {
        $search: JSON.stringify(query),
        $top: "20",
        $select: "id,subject,from,receivedDateTime,bodyPreview,webLink"
      })
    };
  }
  if (service === "outlook-calendar") {
    argumentsFor(value, []);
    return {
      url: url("https://graph.microsoft.com/v1.0/me/calendar/events", {
        $top: "20",
        $select: "id,subject,start,end,organizer,webLink"
      })
    };
  }
  if (service === "slack") {
    const input = argumentsFor(value, ["query", "cursor"]);
    return {
      url: url("https://slack.com/api/search.messages", {
        query: argument(input, "query", true),
        cursor: argument(input, "cursor", false, 2048) ?? "*",
        count: "20",
        highlight: "false"
      })
    };
  }
  const input = argumentsFor(value, ["query", "cursor"]);
  return {
    url: new URL("https://api.notion.com/v1/search"),
    headers: { "Notion-Version": "2025-09-03" },
    body: JSON.stringify({
      query: argument(input, "query", true),
      start_cursor: argument(input, "cursor", false, 2048),
      page_size: 20,
      sort: { direction: "descending", timestamp: "last_edited_time" }
    })
  };
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  if (
    !response.ok ||
    response.redirected ||
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "application/json" ||
    !response.body
  ) {
    await response.body?.cancel();
    throw Error("SERVICE_REMOTE_FAILED");
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 256 * 1024) throw Error("SERVICE_RESPONSE_LIMIT");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return object(JSON.parse(text + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function createServiceConnection(
  scope: Pick<ServiceConnection, "service" | "ownerId" | "projectId" | "revision">,
  credential: () => Promise<string>,
  request: typeof fetch = fetch,
  assertActive: () => void = () => {}
): ServiceConnection {
  return {
    ...scope,
    async execute(operation, input) {
      assertActive();
      const definition = definitions.find((item) => item.id === scope.service);
      if (!definition || !(definition.operations as readonly string[]).includes(operation))
        throw Error("SERVICE_OPERATION_NOT_ALLOWED");
      const planned = operationRequest(scope.service, operation, input),
        token = await credential();
      assertActive();
      if (!/^[\x21-\x7e]{8,8192}$/u.test(token)) throw Error("SERVICE_CREDENTIAL_UNAVAILABLE");
      const bot = scope.service === "telegram-bot";
      if (bot && !validBotToken(token)) throw Error("SERVICE_CREDENTIAL_UNAVAILABLE");
      const target = bot ? new URL("https://api.telegram.org/bot" + token + "/getMe") : planned.url;
      let response: Response;
      try {
        response = await request(target, {
          method: planned.body ? "POST" : "GET",
          headers: {
            ...(bot ? {} : { authorization: `Bearer ${token}` }),
            accept: "application/json",
            ...(planned.body ? { "content-type": "application/json" } : {}),
            ...planned.headers
          },
          ...(planned.body ? { body: planned.body } : {}),
          redirect: "error",
          signal: AbortSignal.timeout(10_000)
        });
      } catch {
        throw Error("SERVICE_REMOTE_FAILED");
      }
      if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined);
        throw Error("SERVICE_RECONNECT_REQUIRED");
      }
      const data = await responseJson(response).catch((error: unknown) => {
        throw Error(
          error instanceof Error && error.message === "SERVICE_RESPONSE_LIMIT"
            ? "SERVICE_RESPONSE_LIMIT"
            : "SERVICE_REMOTE_FAILED"
        );
      });
      assertActive();
      if (
        scope.service === "slack" &&
        data.ok === false &&
        typeof data.error === "string" &&
        ["invalid_auth", "token_revoked", "token_expired", "account_inactive"].includes(data.error)
      )
        throw Error("SERVICE_RECONNECT_REQUIRED");
      if (
        (scope.service === "slack" && data.ok !== true) ||
        JSON.stringify(data).includes(JSON.stringify(token).slice(1, -1))
      )
        throw Error("SERVICE_REMOTE_FAILED");
      return {
        service: scope.service,
        operation,
        observed_at: new Date().toISOString(),
        data: catalogResult(scope.service, data)
      };
    }
  };
}

/** Operator-provisioned delegated tokens. OAuth accounts use the same transport factory.
 * Each connection belongs to one owner/project; env references never leave this module.
 * Malformed or duplicate configuration disables the set rather than partially connecting it.
 */
export function configuredServiceConnections(
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch
): ServiceConnection[] {
  if (!env.KOSMORA_SERVICE_CONNECTIONS_JSON) return [];
  try {
    const entries: unknown = JSON.parse(env.KOSMORA_SERVICE_CONNECTIONS_JSON);
    if (!Array.isArray(entries) || entries.length > 24) return [];
    const seen = new Set<string>();
    return entries.map((value) => {
      const entry = object(value);
      if (
        Object.keys(entry).sort().join(",") !== "owner_id,project_id,service,token_env" ||
        !definitions.some((item) => item.id === entry.service) ||
        typeof entry.owner_id !== "string" ||
        typeof entry.project_id !== "string" ||
        ![entry.owner_id, entry.project_id].every((id) => /^[A-Za-z0-9_-]{1,128}$/u.test(id)) ||
        typeof entry.token_env !== "string" ||
        !/^KOSMORA_SERVICE_TOKEN_[A-Z0-9_]{1,64}$/u.test(entry.token_env)
      )
        throw Error("SERVICE_INVALID_CONFIGURATION");
      const service = entry.service as ServiceId,
        ownerId = entry.owner_id,
        projectId = entry.project_id;
      const token = env[entry.token_env];
      if (service === "telegram-bot" && (!token || !validBotToken(token)))
        throw Error("SERVICE_CREDENTIAL_UNAVAILABLE");
      if (!token || !/^[\x21-\x7e]{8,8192}$/u.test(token))
        throw Error("SERVICE_CREDENTIAL_UNAVAILABLE");
      const key = [service, ownerId, projectId].join(":");
      if (seen.has(key)) throw Error("SERVICE_DUPLICATE_CONNECTION");
      seen.add(key);
      const revision = createHash("sha256")
        .update(JSON.stringify([key, env.KOSMORA_SERVICES_REVISION ?? "1"]))
        .digest("hex")
        .slice(0, 32);
      return createServiceConnection(
        { service, ownerId, projectId, revision },
        () => Promise.resolve(token),
        request
      );
    });
  } catch {
    return [];
  }
}
