import { useId } from "react";
import styles from "./builder.module.css";

export type Variant = "primary" | "alternative";
export type RequestPlan = { method: string; url: string; body?: string };

function payload(plan: RequestPlan) {
  try {
    const data: unknown = JSON.parse(plan.body ?? "");
    return data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function ProposalComparison({
  first,
  second,
  selected,
  locked,
  disabled,
  onSelect
}: {
  first: RequestPlan;
  second: RequestPlan;
  selected: Variant | null;
  locked: boolean;
  disabled: boolean;
  onSelect: (choice: Variant) => void;
}) {
  const group = useId();
  const a = payload(first);
  const b = payload(second);
  if (
    !a ||
    !b ||
    first.method !== second.method ||
    first.url !== second.url ||
    first.body === second.body
  )
    return <p role="alert">Не удалось сверить оба варианта. Откройте предложение заново.</p>;
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const changed = fields.filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  const format = (values: Record<string, unknown>, key: string) =>
    Object.hasOwn(values, key) ? JSON.stringify(values[key]) : "Не передаётся";
  return (
    <fieldset className={styles.form} disabled={disabled || locked}>
      <legend>
        {locked && selected
          ? "Зафиксирован вариант " + (selected === "primary" ? "А" : "Б")
          : "Сравните изменения и выберите один вариант"}
      </legend>
      <code className={styles.target}>
        {first.method} {first.url}
      </code>
      <table className={styles.comparison}>
        <caption>Поля, которые отличаются</caption>
        <thead>
          <tr>
            <th scope="col">Поле</th>
            <th scope="col">А</th>
            <th scope="col">Б</th>
          </tr>
        </thead>
        <tbody>
          {changed.map((key) => (
            <tr key={key}>
              <th scope="row">{key}</th>
              <td>{format(a, key)}</td>
              <td>{format(b, key)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details>
        <summary>Посмотреть оба запроса целиком</summary>
        <pre>{JSON.stringify({ А: a, Б: b }, null, 2)}</pre>
      </details>
      <div className={styles.choices}>
        {(["primary", "alternative"] as const).map((value) => (
          <label key={value}>
            <input
              type="radio"
              name={group}
              checked={selected === value}
              onChange={() => onSelect(value)}
            />
            Вариант {value === "primary" ? "А" : "Б"}
          </label>
        ))}
      </div>
      {!locked && (
        <small>
          Выбор ничего не отправляет. После запроса подтверждения сменить вариант в этом поручении
          нельзя.
        </small>
      )}
    </fieldset>
  );
}
