export type Action = { method: string; path: string; query?: string; body?: string };
export type Template = { connectorId: string; baseUrl: string; document: string };
const page = "page:integer,per_page:integer";
const reads: Action[] = [
  { method: "GET", path: "/branches", query: page },
  { method: "GET", path: "/branches/{branch}" },
  { method: "GET", path: "/commits", query: page + ",sha,path" },
  { method: "GET", path: "/commits/{ref}" },
  { method: "GET", path: "/git/trees/{tree_sha}", query: "recursive" },
  { method: "GET", path: "/git/blobs/{file_sha}" },
  { method: "GET", path: "/contents/{file}", query: "ref" },
  { method: "GET", path: "/issues", query: page + ",state,labels,assignee" },
  { method: "GET", path: "/issues/{issue_number}" },
  { method: "GET", path: "/issues/{issue_number}/comments", query: page },
  { method: "GET", path: "/pulls", query: page + ",state,head,base" },
  { method: "GET", path: "/pulls/{pull_number}" },
  { method: "GET", path: "/pulls/{pull_number}/files", query: page },
  { method: "GET", path: "/pulls/{pull_number}/reviews", query: page },
  { method: "GET", path: "/actions/runs", query: page + ",branch,status,head_sha" },
  { method: "GET", path: "/actions/runs/{run_id}" },
  { method: "GET", path: "/actions/runs/{run_id}/jobs", query: page },
  { method: "GET", path: "/releases", query: page }
];
const writes: Action[] = [
  { method: "POST", path: "/issues", body: "title!,body" },
  { method: "PATCH", path: "/issues/{issue_number}", body: "title,body,state,state_reason" },
  { method: "POST", path: "/issues/{issue_number}/comments", body: "body!" },
  { method: "PATCH", path: "/issues/comments/{comment_id}", body: "body!" },
  { method: "POST", path: "/git/refs", body: "ref!,sha!" },
  { method: "PUT", path: "/contents/{file}", body: "message!,content!,sha,branch!" },
  { method: "POST", path: "/pulls", body: "title!,head!,base!,body,draft:boolean!" },
  { method: "PATCH", path: "/pulls/{pull_number}", body: "title,body,state,base" },
  { method: "POST", path: "/pulls/{pull_number}/reviews", body: "event!,body,commit_id" },
  {
    method: "PUT",
    path: "/pulls/{pull_number}/merge",
    body: "sha!,merge_method,commit_title,commit_message"
  },
  { method: "POST", path: "/actions/runs/{run_id}/rerun" },
  { method: "POST", path: "/actions/runs/{run_id}/cancel" },
  {
    method: "POST",
    path: "/releases",
    body: "tag_name!,target_commitish,name,body,draft:boolean!,prerelease:boolean"
  }
];
function fields(value = "") {
  const names = new Set<string>();
  return value.trim()
    ? value.split(",").map((token) => {
        const parsed = /^([A-Za-z_][\w.-]{0,79})(?::(integer|number|string|boolean))?(!)?$/u.exec(
          token.trim()
        );
        if (
          !parsed ||
          names.has(parsed[1]!) ||
          /^(?:__proto__|prototype|constructor|_method|authorization|cookie|host|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/iu.test(
            parsed[1]!
          )
        )
          throw Error("Проверьте имена полей и типы. Секреты в параметры добавлять нельзя.");
        const name = parsed[1]!;
        names.add(name);
        return { name, required: !!parsed[3], schema: { type: parsed[2] ?? "string" } };
      })
    : [];
}
export function serviceTemplate(
  connectorId: string,
  baseUrl: string,
  actions: Action[],
  auth: "none" | "bearer" | "api_key",
  header = "X-API-Key"
): Template {
  if (
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(connectorId) ||
    /^(builder|preview)$/iu.test(connectorId)
  )
    throw Error("Укажите уникальное имя латиницей без пробелов.");
  if (
    !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[\w.-]+)*\/?$/iu.test(baseUrl) ||
    /\/\.{1,2}(?:\/|$)/u.test(baseUrl)
  )
    throw Error("Нужен публичный HTTPS-адрес без параметров и ключей.");
  if (
    auth === "api_key" &&
    !/^(?:x-api-key|api-key|x-auth-token|x-access-token|x-[a-z0-9-]{1,40}-api-key)$/iu.test(header)
  )
    throw Error("Укажите поддерживаемый заголовок, например X-API-Key.");
  const paths: Record<string, Record<string, unknown>> = {};
  if (!actions.length) throw Error("Добавьте действие.");
  for (const action of actions) {
    const { path, method } = action;
    if (
      !/^(?:GET|POST|PUT|PATCH|DELETE)$/u.test(method) ||
      !/^\/(?:[\w.-]+|\{[A-Za-z_][\w-]*\})(?:\/(?:[\w.-]+|\{[A-Za-z_][\w-]*\}))*$/u.test(path) ||
      path.length > 256 ||
      /\/\.{1,2}(?:\/|$)/u.test(path)
    )
      throw Error("Проверьте путь. Пример — /contacts/{id}.");
    const params = Array.from(path.matchAll(/\{([\w-]+)\}/gu), (m) => ({
      in: "path",
      name: m[1]!,
      required: true,
      schema: { type: "string" }
    }));
    if (new Set(params.map((p) => p.name)).size !== params.length)
      throw Error("Не повторяйте параметры пути.");
    const item = (paths[path] ??= {});
    const verb = method.toLowerCase();
    if (item[verb]) throw Error("Этот метод и путь уже добавлены.");
    const body = fields(action.body);
    if (body.length && method === "GET") throw Error("Для GET используйте параметры поиска.");
    item[verb] = {
      parameters: [...params, ...fields(action.query).map((f) => ({ ...f, in: "query" }))],
      ...(body.length
        ? {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    properties: Object.fromEntries(body.map((f) => [f.name, f.schema])),
                    required: body.filter((f) => f.required).map((f) => f.name)
                  }
                }
              }
            }
          }
        : {}),
      responses: { default: { description: "API response" } }
    };
  }
  const security =
    auth === "none"
      ? {}
      : {
          security: [{ access: [] }],
          components: {
            securitySchemes: {
              access:
                auth === "bearer"
                  ? { type: "http", scheme: "bearer" }
                  : { type: "apiKey", in: "header", name: header }
            }
          }
        };
  return {
    connectorId,
    baseUrl,
    document: JSON.stringify({
      openapi: "3.0.3",
      info: { title: connectorId, version: "1" },
      paths,
      ...security
    })
  };
}
export function githubTemplate(
  input: string,
  access: "public" | "read" | "write",
  directory = ""
): Template {
  const repo = input
    .trim()
    .replace(/^https:\/\/github\.com\//iu, "")
    .replace(/\/$/u, "")
    .replace(/\.git$/iu, "");
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/iu.test(repo) ||
    /\/\.{1,2}$/u.test(repo)
  )
    throw Error("Укажите владельца и репозиторий в формате owner/repository.");
  const folder = directory.trim().replace(/\/$/u, "");
  if (
    directory.trim() &&
    (folder.length > 160 ||
      !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(folder) ||
      folder.split("/").some((part) => part === "." || part === ".."))
  )
    throw Error("Укажите папку без начального слеша и переходов на уровень выше.");
  const key = repo.toLowerCase();
  // Keep similar repository names and folder presets distinct after slug truncation.
  let suffix = 2166136261;
  for (const char of key + "/" + folder) suffix = Math.imul(suffix ^ char.charCodeAt(0), 16777619);
  const actions = access === "write" ? [...reads, ...writes] : reads;
  return serviceTemplate(
    "gh-" + key.replace(/[^a-z0-9_-]/gu, "-").slice(0, 53) + "-" + (suffix >>> 0).toString(36),
    "https://api.github.com/repos/" + repo,
    actions.map((a) =>
      folder && a.path === "/contents/{file}"
        ? { ...a, path: "/contents/" + folder + "/{file}" }
        : a
    ),
    access === "public" ? "none" : "bearer"
  );
}
