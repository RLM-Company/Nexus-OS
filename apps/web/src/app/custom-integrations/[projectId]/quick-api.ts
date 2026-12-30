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
  { method: "POST", path: "/issues", body: "title!,body,labels:string[],assignees:string[]" },
  {
    method: "PATCH",
    path: "/issues/{issue_number}",
    body: "title,body,state,state_reason,labels:string[],assignees:string[]"
  },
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
const unsafeField =
  /^(?:__proto__|prototype|constructor|_method|authorization|cookie|host|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/iu;

function fields(value = "", allowList = false) {
  const names = new Set<string>();
  return value.trim()
    ? value.split(",").map((token) => {
        const parsed =
          /^([A-Za-z_][\w.-]{0,79})(?::(integer|number|string|boolean)(\[\])?)?(!)?$/u.exec(
            token.trim()
          );
        if (!parsed || names.has(parsed[1]!) || unsafeField.test(parsed[1]!))
          throw Error("Проверьте имена полей и типы. Секреты в параметры добавлять нельзя.");
        if (parsed[3] && !allowList) throw Error("Списки доступны только в полях JSON.");
        const name = parsed[1]!;
        names.add(name);
        const item = { type: parsed[2] ?? "string" };
        return {
          name,
          required: !!parsed[4],
          schema: parsed[3] ? { type: "array", items: item } : item
        };
      })
    : [];
}
/** Local inference only. Only names, types and structure enter the template.
 * Require one specimen per list so missing fields never become optional by accident. */
function exampleSchema(raw: string) {
  if (raw.length > 16_384) throw Error("Сократите пример JSON до 16 384 символов.");
  let sample: unknown;
  try {
    sample = JSON.parse(raw);
  } catch {
    throw Error("Проверьте скобки и кавычки в примере JSON.");
  }
  let remaining = 256;
  const infer = (value: unknown, depth: number): Record<string, unknown> => {
    if (--remaining < 0 || depth > 6)
      throw Error("Слишком сложный пример JSON. Упростите структуру.");
    if (typeof value === "boolean" || typeof value === "string") return { type: typeof value };
    if (typeof value === "number" && Number.isFinite(value)) {
      if (Number.isInteger(value) && !Number.isSafeInteger(value))
        throw Error("Укажите большой идентификатор строкой.");
      return { type: Number.isInteger(value) ? "integer" : "number" };
    }
    if (Array.isArray(value)) {
      if (value.length !== 1 || Array.isArray(value[0]))
        throw Error("Оставьте в каждом списке один пример значения или объекта.");
      return { type: "array", items: infer(value[0], depth + 1) };
    }
    if (!value || typeof value !== "object")
      throw Error("Замените null примером значения нужного типа.");
    const names = Object.keys(value).sort();
    if (!names.length || names.length > 64)
      throw Error("В каждом объекте примера должно быть от 1 до 64 полей.");
    const properties = Object.fromEntries(
      names.map((name) => {
        if (
          !/^[A-Za-z_][\w.-]{0,79}$/u.test(name) ||
          unsafeField.test(name) ||
          /^(?:password|secret|token|private[_-]?key)$/iu.test(name)
        )
          throw Error("Проверьте имена полей и уберите из примера поля с секретами.");
        return [name, infer((value as Record<string, unknown>)[name], depth + 1)];
      })
    );
    return { type: "object", additionalProperties: false, required: names, properties };
  };
  return infer(sample, 0);
}

function bodySchema(raw = "") {
  if (raw.trimStart().startsWith("{")) return exampleSchema(raw);
  const body = fields(raw, true);
  if (!body.length) return null;
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(body.map((f) => [f.name, f.schema])),
    required: body.filter((f) => f.required).map((f) => f.name)
  };
}

export function serviceTemplate(
  connectorId: string,
  baseUrl: string,
  actions: Action[],
  auth: "none" | "bearer" | "api_key",
  header = "Api-Key"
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
    !/^(?:api-key|x-(?:auth-token|access-token|(?:[a-z0-9-]{1,40}-)?api-key))$/iu.test(header)
  )
    throw Error("Укажите поддерживаемый заголовок, например Api-Key.");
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
    const schema = bodySchema(action.body);
    if (schema && method === "GET") throw Error("Для GET используйте параметры поиска.");
    item[verb] = {
      parameters: [...params, ...fields(action.query).map((f) => ({ ...f, in: "query" }))],
      ...(schema
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema } }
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
export function gitlabTemplate(input: string, access: "public" | "read" | "write"): Template {
  const project = input.trim();
  if (!/^[1-9][0-9]{0,15}$/u.test(project) || !Number.isSafeInteger(Number(project)))
    throw Error("Укажите числовой ID проекта GitLab.com.");
  const actions: Action[] = [
    { method: "GET", path: "/repository/branches", query: page + ",search" },
    { method: "GET", path: "/repository/commits", query: page + ",ref_name,path" },
    { method: "GET", path: "/repository/tree", query: page + ",ref,path,recursive:boolean" },
    { method: "GET", path: "/issues", query: page + ",state,labels,search" },
    { method: "GET", path: "/issues/{issue_iid}" },
    { method: "GET", path: "/merge_requests", query: page + ",state,search" },
    { method: "GET", path: "/merge_requests/{merge_request_iid}" },
    { method: "GET", path: "/pipelines", query: page + ",ref,status" }
  ];
  if (access === "write") {
    actions.push(
      { method: "POST", path: "/issues", body: "title!,description,labels,assignee_ids:integer[]" },
      {
        method: "PUT",
        path: "/issues/{issue_iid}",
        body: "title,description,add_labels,remove_labels,assignee_ids:integer[],state_event"
      },
      { method: "POST", path: "/issues/{issue_iid}/notes", body: "body!" }
    );
  }
  return serviceTemplate(
    "gl-" + project,
    "https://gitlab.com/api/v4/projects/" + project,
    actions,
    access === "public" ? "none" : "bearer"
  );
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
