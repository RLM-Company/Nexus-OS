import type { RecordMapping } from "@cosmora/core/integrations-browser";
import styles from "./builder.module.css";

type Issue = {
  operation_index: number;
  method: string;
  path: string | null;
  field_path: string;
  reason: string;
  message: string;
  remediation: string;
  review_only: boolean;
};
type Access = { kind: "none" | "bearer" | "oauth2" } | { kind: "api_key"; name: string };
const accessNames = {
  api_key: "API-ключ",
  basic: "HTTP Basic",
  bearer: "Bearer",
  oauth2: "OAuth 2.0",
  unsupported: "нераспознанная схема доступа"
};
export type Draft = {
  connector_id: string;
  base_url: string;
  draft_sha256: string;
  record_readers?: { operation_id: string; read_operation_id: string; parameter: string }[];
  operations: {
    record_readback?: RecordMapping;
    id: string;
    method: string;
    path: string;
    exact_auth: Access | null;
    auth_kinds?: (keyof typeof accessNames)[];
    parameters: unknown[];
    body: unknown;
  }[];
  skipped: { operation_index: number; reason: string }[];
  compatibility?: { can_save: boolean; issues: Issue[] };
  execution_enabled: false;
};
export type Preview = {
  draft: Draft;
  previous?: Draft | null;
  document: string;
  expectedRevision: number;
  evidence: { method: string; path: string; excerpt: string }[];
  quick?: boolean;
};

function accessLabel(access: Access | null) {
  switch (access?.kind) {
    case "none":
      return "без авторизации";
    case "bearer":
      return "токен Bearer";
    case "api_key":
      return "API-ключ в заголовке " + access.name;
    case "oauth2":
      return "OAuth 2.0";
    default:
      return null;
  }
}

export function saveBlocker(
  { draft, quick, previous, expectedRevision }: Preview,
  isImport: boolean
) {
  if (expectedRevision > 0 && !previous)
    return "Предыдущая версия недоступна для сравнения. Обновите библиотеку и проверьте схему ещё раз.";
  const report = draft.compatibility;
  if (draft.skipped.length || report?.issues.some((issue) => !issue.review_only))
    return "Чтобы сохранить черновик, исправьте заблокированные операции и повторите проверку.";
  if (!draft.operations.length)
    return "В разделе paths нет операций. Добавьте хотя бы одну операцию и повторите проверку.";
  if (draft.execution_enabled !== false || ((isImport || report) && report?.can_save !== true))
    return "Сервер не подтвердил совместимость. Повторите проверку перед сохранением.";
  if (quick && draft.operations.some((operation) => !accessLabel(operation.exact_auth)))
    return "Для быстрой настройки укажите поддерживаемый способ доступа и повторите проверку.";
  return "";
}

function operationLabel(issue: Issue) {
  const index = "Операция №" + issue.operation_index;
  const method = issue.method === "?" ? index : issue.method;
  if (issue.path) return method + " " + issue.path;
  return method === index ? index : method + " · " + index;
}

function Explanation({ issue }: { issue: Issue }) {
  return (
    <div className={styles.explanation}>
      <code>{issue.field_path}</code>
      <p>{issue.message}</p>
      <p>{issue.remediation}</p>
    </div>
  );
}

export function Compatibility({ draft, evidence }: Pick<Preview, "draft" | "evidence">) {
  const issues = new Map(draft.compatibility?.issues.map((item) => [item.operation_index, item]));
  if (!draft.skipped.length && !draft.operations.length) return null;
  // The compiler counts skipped operations too. A redacted path cannot identify a row.
  const skipped = new Set(draft.skipped.map((item) => item.operation_index));
  let index = 0;
  const operations = draft.operations.map((operation) => {
    do index++;
    while (skipped.has(index));
    return { operation, issue: issues.get(index) };
  });
  return (
    <ul className={styles.compatibility} aria-label="Совместимость операций">
      {draft.skipped.map(({ operation_index: index }) => {
        const issue = issues.get(index);
        return (
          <li key={index}>
            <strong>
              <bdi>{issue ? operationLabel(issue) : "Операция №" + index}</bdi>
              {" — "}Заблокирована
            </strong>
            {issue ? (
              <Explanation issue={issue} />
            ) : (
              <p>Проверьте описание операции в исходной спецификации и повторите проверку.</p>
            )}
          </li>
        );
      })}
      {operations.map(({ operation, issue }) => {
        const { method, path } = operation;
        const access = accessLabel(operation.exact_auth);
        const kinds = operation.auth_kinds?.map((kind) => accessNames[kind]).join(", ");
        return (
          <li key={operation.id}>
            <details>
              <summary>
                <bdi>{issue ? operationLabel(issue) : method + " " + path}</bdi>
                {" — "}
                {access && !issue ? (
                  "Поддерживается · " + access
                ) : (
                  <strong>Только просмотр{kinds && " · " + kinds}</strong>
                )}
              </summary>
              <pre>
                {JSON.stringify(
                  {
                    parameters: operation.parameters,
                    body: operation.body,
                    auth: operation.exact_auth ?? { review_only: true, kinds: operation.auth_kinds }
                  },
                  null,
                  2
                )}
              </pre>
              {evidence
                .filter((entry) => entry.path === path && entry.method === method)
                .map((entry) => (
                  <p key={entry.method + entry.path}>Источник: {entry.excerpt}</p>
                ))}
            </details>
            {operation.record_readback && (
              <p>
                Сверка ID · <bdi>{operation.record_readback.created_id}</bdi> →{" "}
                <bdi>{"{" + operation.record_readback.parameter + "}"}</bdi> →{" "}
                <bdi>{operation.record_readback.read_id}</bdi>
              </p>
            )}
            {issue ? (
              <Explanation issue={issue} />
            ) : !access ? (
              <p>Способ доступа не определён. Уточните авторизацию в документации сервиса.</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
