import type { Draft, Preview } from "./compatibility";
import styles from "./builder.module.css";

type Operation = Draft["operations"][number];
const route = (op: Operation) => op.method + " " + op.path;
const auth = (op: Operation) => op.exact_auth ?? op.auth_kinds ?? null;
const different = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
export function revisionChanges(previous: Draft, draft: Draft) {
  const before = new Map(previous.operations.map((op) => [route(op), op]));
  const after = new Map(draft.operations.map((op) => [route(op), op]));
  const changes: { label: string; before?: Operation; after?: Operation }[] = [];
  for (const [key, op] of after) {
    const old = before.get(key);
    if (!old) {
      changes.push({ label: "Добавлено · " + key, after: op });
      continue;
    }
    const fields = [
      ...(different(auth(old), auth(op)) ? ["доступ"] : []),
      ...(different(old.parameters, op.parameters) ? ["параметры"] : []),
      ...(different(old.record_readback, op.record_readback) ? ["сверка записи"] : []),
      ...(different(old.body, op.body) ? ["поля запроса"] : [])
    ];
    if (fields.length)
      changes.push({ label: key + " · " + fields.join(", "), before: old, after: op });
  }
  for (const [key, op] of before)
    if (!after.has(key)) changes.push({ label: "Удалено · " + key, before: op });
  return changes;
}

function Fields({ label, op }: { label: string; op: Operation }) {
  return (
    <>
      <strong>{label}</strong>
      <pre>
        {JSON.stringify(
          {
            auth: auth(op),
            parameters: op.parameters,
            body: op.body,
            record_readback: op.record_readback
          },
          null,
          2
        )}
      </pre>
    </>
  );
}
export function RevisionChanges({ preview }: { preview: Preview }) {
  const { previous, draft, expectedRevision } = preview;
  if (!expectedRevision) return null;
  if (!previous) return null;
  const changes = revisionChanges(previous, draft);
  return (
    <section className={styles.picker} aria-label="Изменения подключения">
      <strong>Сравнение с версией {expectedRevision}</strong>
      {previous.base_url !== draft.base_url && (
        <p>
          Адрес изменится с <bdi>{previous.base_url}</bdi> на <bdi>{draft.base_url}</bdi>.
        </p>
      )}
      {changes.length === 0 && <p>Состав операций, поля и способы доступа совпадают.</p>}
      {changes.map((change) => (
        <details key={change.label}>
          <summary>{change.label}</summary>
          {change.before && <Fields label="Было" op={change.before} />}
          {change.after && <Fields label="Станет" op={change.after} />}
        </details>
      ))}
      <p>При замене версии прежние разрешения на операции нужно будет выдать заново.</p>
    </section>
  );
}
