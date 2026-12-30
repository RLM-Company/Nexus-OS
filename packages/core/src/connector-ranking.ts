/** Local hints only. Rank the tools a caller already has, never grant or dispatch. */
export type ConnectorAction = { method: string; path: string; connector?: string };

const nouns: [RegExp, string][] = [
  [/^(?:задач|тикет|заявк|баг|ишью|issues?$|tickets?$|tasks?$)/u, "issue"],
  [/^(?:комментар|отзыв|comments?$)/u, "comment"],
  [/^(?:заказ|orders?$)/u, "order"],
  [/^(?:товар|продукт|products?$|items?$)/u, "product"],
  [/^(?:клиент|контакт|contacts?$|customers?$|clients?$)/u, "contact"],
  [/^(?:сч[её]т|invoices?$)/u, "invoice"],
  [/^(?:пользовател|users?$)/u, "user"],
  [/^(?:письм|почт|сообщени|messages?$|emails?$|mail$)/u, "message"],
  [/^(?:встреч|событи|events?$|meetings?$)/u, "event"],
  [/^(?:документ|documents?$|docs?$)/u, "document"],
  [/^(?:файл|files?$|contents?$)/u, "file"],
  [/^(?:ветк|веток|branches$|branch$|refs$)/u, "branch"],
  [/^(?:коммит|commits?$)/u, "commit"],
  [/^(?:репозитори|repos?$|repositories$|repository$)/u, "repository"],
  [/^(?:релиз|releases?$)/u, "release"],
  [/^(?:запуск|сборк|runs?$|pipelines?$|builds?$)/u, "run"],
  [/^(?:pr|mr|pulls?|merge)$/u, "pull"]
];
const concept = (token: string) =>
  nouns.find(([pattern]) => pattern.test(token))?.[1] ??
  (token.length > 3 ? token.replace(/s$/u, "") : token);
const terms = (input: string) =>
  input
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\d]+/gu) ?? [];
const ignored =
  /^(?:api|v\d+|id|list|get|data|the|for|and|with|all|все|всё|для|или|под|как|это|мой|мне|из|на|по)$/u;

/** Return a reusable scorer so a long task is parsed only once per list. */
export function scoreConnectorTask(input: string) {
  const task = terms(input.slice(0, 2000));
  const keywords = new Set(task.filter((word) => !ignored.test(word)).map(concept));
  const has = (pattern: RegExp) => task.some((word) => pattern.test(word));
  const methods = new Set<string>();
  const readOnly = has(
    /^(?:не|нет|только|без|никогда|no|not|never|without|only|don|dont|readonly)$/u
  );
  if (!readOnly) {
    if (
      has(
        /^(?:созда|созд[а-я]*й|добав|отправ|оформ|заве[дс]|опублик|запуст|post$|create$|send$|add$|publish$|rerun$)/u
      )
    )
      methods.add("POST");
    if (
      has(
        /^(?:измен|обнов|исправ|поменя|закр[оы]|назнач|редактир|замен|update$|edit$|change$|assign$|close$|patch$|put$)/u
      )
    ) {
      methods.add("PATCH");
      methods.add("PUT");
    }
    if (has(/^(?:удал|delete$|remove$)/u)) methods.add("DELETE");
  }
  if (
    !methods.size ||
    has(
      /^(?:прочита|откро|получ|прове|найд|покаж|вывед|свер|найти|список$|get$|read$|find$|check$|list$|show$)/u
    )
  )
    methods.add("GET");
  const specific = has(/^\d+$|^(?:id|номер|номером)$/u);
  return ({ method, path, connector }: ConnectorAction) => {
    if (!methods.has(method)) return 0;
    const segments = path.split("/").filter((part) => part && !part.startsWith("{"));
    const leaf = terms(segments.at(-1) ?? "")
      .filter((word) => !ignored.test(word))
      .map(concept);
    if (!leaf.some((term) => keywords.has(term))) return 0;
    const parent = terms(segments.slice(0, -1).join(" ")).map(concept);
    const connectorMatch = connector && terms(connector).some((w) => keywords.has(concept(w)));
    const one = /\/\{[^}]+\}$/u.test(path);
    return (
      10 +
      (one === specific ? 3 : 0) +
      (connectorMatch ? 5 : 0) +
      Math.min(3, parent.filter((term) => keywords.has(term)).length) -
      Math.min(3, parent.filter((term) => !keywords.has(term)).length)
    );
  };
}

/** Keep built-in tools in their original slots. Stable ties and unknown tasks
 * preserve the original order, including the complete authorized fallback. */
export function orderConnectorTools<T extends { proposalTarget?: ConnectorAction }>(
  tools: readonly T[],
  task: string
) {
  if (!task.trim()) return [...tools];
  const score = scoreConnectorTask(task);
  const ranked = tools.flatMap((tool) =>
    tool.proposalTarget ? [{ tool, score: score(tool.proposalTarget) }] : []
  );
  ranked.sort((a, b) => b.score - a.score);
  let at = 0;
  return tools.map((tool) => (tool.proposalTarget ? ranked[at++]!.tool : tool));
}
