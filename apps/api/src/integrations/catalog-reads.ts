/** Fixed, one-page reads. No user-supplied URLs, queries, token paths or mutations. */
export const catalogReads = [
  { id: "linear", app: "Linear", operations: ["issues"] },
  { id: "github-projects", app: "GitHub Projects", operations: ["projects"] },
  { id: "dropbox", app: "Dropbox", operations: ["files"] },
  { id: "google-tasks", app: "Google Tasks", operations: ["lists"] },
  { id: "microsoft-teams", app: "Microsoft Teams", operations: ["teams"] },
  { id: "telegram-bot", app: "Telegram Bot API", operations: ["bot"] }
] as const;
export function catalogRequest(service: string, operation: string, input: Record<string, unknown>) {
  const entry = catalogReads.find((row) => row.id === service);
  if (!entry) return;
  if (
    entry.operations[0] !== operation ||
    Object.keys(input).some((k) => service !== "github-projects" || k !== "organization")
  )
    throw Error("SERVICE_INVALID_INPUT");
  switch (entry.id) {
    case "github-projects": {
      const login = input.organization;
      if (
        typeof login !== "string" ||
        !/^(?!.*--)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/u.test(login)
      )
        throw Error("SERVICE_INVALID_INPUT");
      return {
        url: new URL("https://api.github.com/graphql"),
        body: JSON.stringify({
          query:
            "query Projects($login:String!){organization(login:$login){projectsV2(first:20){nodes{id title number url} pageInfo{hasNextPage}}}}",
          variables: { login }
        })
      };
    }
    case "linear":
      return {
        url: new URL("https://api.linear.app/graphql"),
        body: JSON.stringify({
          query:
            "query Issues { issues(first:20) { nodes { id identifier title url } pageInfo { hasNextPage } } }"
        })
      };
    case "dropbox":
      return {
        url: new URL("https://api.dropboxapi.com/2/files/list_folder"),
        body: JSON.stringify({ path: "", recursive: false, limit: 20 })
      };
    case "google-tasks":
      return {
        url: new URL("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=20")
      };
    case "microsoft-teams":
      return { url: new URL("https://graph.microsoft.com/v1.0/me/joinedTeams") };
    // The bot token is inserted in memory only at dispatch, never in the plan.
    case "telegram-bot":
      return { url: new URL("https://api.telegram.org/getMe") };
  }
}
const invalid = (): never => {
  throw Error("SERVICE_REMOTE_FAILED");
};
function record(v: unknown) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return invalid();
  return v as Record<string, unknown>;
}
function text(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return invalid();
  return value;
}
function page(values: unknown, fields: string[], more: unknown) {
  if (!Array.isArray(values) || typeof more !== "boolean") return invalid();
  return {
    items: values.slice(0, 20).map((value: unknown) => {
      const row = record(value);
      return Object.fromEntries(fields.map((key) => [key, text(row[key])]));
    }),
    has_more: more || values.length > 20
  };
}
/** Only return fields needed for this read. A 200 with GraphQL errors is not a successful check. */
export function catalogResult(
  service: string,
  data: Record<string, unknown>
): Record<string, unknown> {
  switch (service) {
    case "linear":
    case "github-projects": {
      if (data.errors !== undefined || data.error !== undefined) return invalid();
      const root = record(data.data);
      const collection = record(
        service === "linear" ? root.issues : record(root.organization).projectsV2
      );
      return page(
        collection.nodes,
        service === "linear" ? ["id", "identifier", "title", "url"] : ["id", "title", "url"],
        record(collection.pageInfo).hasNextPage
      );
    }
    case "dropbox":
      if (data.error !== undefined) return invalid();
      return page(data.entries, [".tag", "name", "id"], data.has_more);
    case "google-tasks":
      if (
        data.error !== undefined ||
        data.kind !== "tasks#taskLists" ||
        (data.nextPageToken !== undefined && typeof data.nextPageToken !== "string")
      )
        return invalid();
      return page(
        data.items === undefined ? [] : data.items,
        ["id", "title"],
        Boolean(data.nextPageToken)
      );
    case "microsoft-teams":
      if (data.error !== undefined) return invalid();
      return page(data.value, ["id", "displayName"], Boolean(data["@odata.nextLink"]));
    case "telegram-bot": {
      const bot = record(data.result);
      if (
        data.ok !== true ||
        bot.is_bot !== true ||
        typeof bot.id !== "number" ||
        !Number.isSafeInteger(bot.id) ||
        bot.id <= 0
      )
        return invalid();
      return { id: bot.id, username: text(bot.username), first_name: text(bot.first_name) };
    }
    default:
      return data;
  }
}

export function validBotToken(value: string) {
  return /^[1-9][0-9]{4,15}:[A-Za-z0-9_-]{30,100}$/u.test(value);
}
