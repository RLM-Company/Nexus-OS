import type { Detail } from "./skill-model";

const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "medium" });
export function SkillOrigin({ origin }: { origin: Detail["origin"] }) {
  if (
    origin?.kind !== "experience" ||
    origin.version !== 1 ||
    !Array.isArray(origin.examples) ||
    origin.examples.length !== 2 ||
    origin.examples.some((example) => !Number.isFinite(Date.parse(example?.completed_at)))
  )
    return null;
  return (
    <details>
      <summary>Как создан навык</summary>
      <p>Основа первой версии — две завершённые задачи из личного чата.</p>
      <ol>
        {origin.examples.map(({ completed_at }, index) => (
          <li key={index}>
            <time dateTime={completed_at}>{date.format(new Date(completed_at))}</time>
          </li>
        ))}
      </ol>
      <p>Даты и сообщения из чата не входят в пакет для переноса.</p>
    </details>
  );
}
