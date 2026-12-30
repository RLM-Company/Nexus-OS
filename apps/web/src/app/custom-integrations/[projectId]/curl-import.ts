import { serviceTemplate } from "./quick-api";

// Parse a small subset of the text format. No shell, variable expansion,
// file reads, redirects, header forwarding or requests to the destination.
function words(source: string) {
  if (!source || source.length > 32768) throw Error("Вставьте одну команду до 32 768 символов.");
  const raw = source.trim().replace(/\\\r?\n/gu, " ");
  const result: string[] = [];
  let token = "",
    quote = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if ((c.charCodeAt(0) < 32 && c !== "\t") || c.charCodeAt(0) === 127)
      throw Error("Нужна одна команда. Для переноса используйте обратную косую черту.");
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && c === "\\") {
        const next = raw[++i];
        if (next !== '"' && next !== "\\") throw Error("Проверьте экранирование кавычек.");
        token += next;
      } else if (quote === '"' && (c === "$" || c.charCodeAt(0) === 96))
        throw Error("Подстановки команд не поддерживаются.");
      else token += c;
    } else if (c === "'" || c === '"') quote = c;
    else if (/\s/u.test(c)) {
      if (token) result.push(token);
      token = "";
    } else if (/[;&|<>$()\\]/u.test(c) || c.charCodeAt(0) === 96)
      throw Error("Уберите команды оболочки. Адрес с параметрами заключите в кавычки.");
    else token += c;
  }
  if (quote) throw Error("Проверьте парные кавычки.");
  if (token) result.push(token);
  if (!/^curl(?:\.exe)?$/iu.test(result.shift() ?? ""))
    throw Error("Начните с curl и укажите один адрес HTTPS.");
  return result;
}

const sensitive =
  /^(?:authorization|password|pass|cookie|secret|signature|key|token|auth|code|sig|session|.*[-_](?:token|key|secret|password|signature)|apiKey|accessToken|clientSecret)$/iu;
export function importCurl(name: string, input: string) {
  const tokens = words(input);
  let url = "",
    method = "",
    body = "",
    header = "",
    json = false,
    contentType = false;
  let auth: "none" | "bearer" | "api_key" = "none";
  const unsupported = () =>
    Error(
      "Проверьте метод, адрес, заголовки и параметры. Доступны -X, -H, --url и JSON без файлов."
    );
  for (let i = 0; i < tokens.length; i++) {
    const flag = tokens[i]!;
    const next = () => {
      const value = tokens[++i];
      if (!value || value.startsWith("-") || value.startsWith("@")) throw unsupported();
      return value;
    };
    if (flag === "-X" || flag === "--request") {
      if (method) throw unsupported();
      method = next().toUpperCase();
    } else if (flag === "-H" || flag === "--header") {
      const match = /^([A-Za-z0-9-]+):\s*(.+)$/u.exec(next());
      if (!match) throw unsupported();
      const key = match[1]!,
        value = match[2]!.trim();
      if (/^accept$/iu.test(key) && /^(?:\*\/\*|application\/(?:[\w.-]+\+)?json)$/iu.test(value))
        continue;
      if (
        /^content-type$/iu.test(key) &&
        !contentType &&
        /^application\/json(?:;\s*charset=utf-8)?$/iu.test(value)
      ) {
        contentType = true;
        continue;
      }
      if (auth !== "none") throw unsupported();
      if (/^authorization$/iu.test(key) && /^bearer\s+\S+$/iu.test(value)) auth = "bearer";
      else if (
        /^(?:api-key|x-(?:auth-token|access-token|(?:[a-z0-9-]{1,40}-)?api-key))$/iu.test(key)
      ) {
        header = key;
        auth = "api_key";
      } else
        throw Error(
          "Неподдерживаемый заголовок. Оставьте JSON и один способ входа, Bearer или API-ключ."
        );
    } else if (["--json", "-d", "--data", "--data-raw", "--data-binary"].includes(flag)) {
      if (body) throw unsupported();
      body = next().trim();
      if (!body.startsWith("{")) throw Error("Поддерживается один объект JSON без чтения файлов.");
      json = flag === "--json";
    } else if (!url && (flag === "--url" || flag.startsWith("https://")))
      url = flag === "--url" ? next() : flag;
    else throw unsupported();
  }
  if (body && !json && !contentType)
    throw Error("Для JSON укажите Content-Type application/json или используйте --json.");
  const parts = /^(https:\/\/[a-z0-9.-]+\.[a-z]{2,})(\/[\w./{}-]+)(?:\?([^#\s]+))?$/iu.exec(url);
  if (!parts) throw Error("Нужен адрес HTTPS с путём, без логина, пароля и фрагмента.");
  // A standalone value after '?' would otherwise be copied as a field name.
  if (parts[3]?.split("&").some((pair) => !pair.includes("=")))
    throw Error("Каждому параметру адреса нужно имя, например ?page=1.");
  const query: string[] = [];
  for (const key of new URLSearchParams(parts[3]).keys()) {
    if (sensitive.test(key) || !/^[a-zA-Z_][\w.-]{0,79}$/u.test(key))
      throw Error("Уберите секреты и нестандартные имена параметров из адреса.");
    query.push(key + "!");
  }
  const placeholders = new Set(parts[2]!.match(/\{[\w-]+\}/gu));
  let nextId = 1;
  const path = parts[2]!
    .split("/")
    .map((segment) => {
      if (/^(?:\d+|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu.test(segment)) {
        let param;
        do {
          param = nextId === 1 ? "{id}" : "{id" + nextId + "}";
          nextId++;
        } while (placeholders.has(param));
        return param;
      }
      if (
        segment.length > 48 ||
        /^[a-z0-9_-]{32,}$/iu.test(segment) ||
        /^(?:sk-|gh[pousr]_|glpat-|github_pat_|xox[baprs]-|AKIA)/iu.test(segment)
      )
        throw Error("Замените приватные части пути на параметры, например {id}.");
      return segment;
    })
    .join("/");
  const action = { method: method || (body ? "POST" : "GET"), path, query: query.join(","), body };
  const template = serviceTemplate(name.trim(), parts[1]!, [action], auth, header);
  return { template, method: action.method, path, auth };
}
