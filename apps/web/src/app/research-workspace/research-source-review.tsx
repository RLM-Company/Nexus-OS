"use client";
import { useMemo } from "react";
import { reviewResearchSources, type ReviewSource } from "@cosmora/contracts/research-evidence";
import styles from "./research-workspace.module.css";
export function ResearchSourceReviewPanel({
  sources,
  runId
}: {
  sources: readonly ReviewSource[];
  runId: string;
}) {
  const review = useMemo(() => reviewResearchSources(sources), [sources]);
  const link = (ref: string) => {
    const [source, excerpt] = ref.split(":");
    return excerpt ? <a href={"#research-" + runId + "-" + source + "-" + excerpt}>{ref}</a> : ref;
  };
  return (
    <section aria-label="Проверка источников">
      <h3>Происхождение и согласованность источников</h3>
      <p>
        Прочитано: {review.sources.length} · разных хостов: {review.hostCount} · условных групп
        сходства: {review.groupCount}.
      </p>
      <small>
        Группы объединяют одинаковые хосты, дайджесты и похожие выдержки. Это не число независимых
        подтверждений. HTTPS и наличие снимка не доказывают достоверность.
      </small>
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Источник</th>
              <th>Хост / транспорт</th>
              <th>Снимок</th>
              <th>Группа</th>
              <th>Отметка владельца</th>
            </tr>
          </thead>
          <tbody>
            {review.sources.map((s) => (
              <tr key={s.id}>
                <th scope="row">{s.id}</th>
                <td>
                  {s.host} · {s.transport}
                </td>
                <td>
                  {s.snapshot ? "Дайджест" : "Нет дайджеста"}
                  {s.reused ? " · повторно использован" : ""}; {s.excerptCount} выдержек
                </td>
                <td>{s.group}</td>
                <td>
                  {s.ownerRole === "primary"
                    ? "Первичный"
                    : s.ownerRole === "independent"
                      ? "Независимый"
                      : "Не проверено"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Сходство свидетельств ({review.similarCount})</summary>
        {review.similar.length ? (
          <ul>
            {review.similar.map((pair) => (
              <li key={pair.left + pair.right}>
                {link(pair.left)} / {link(pair.right)} —{" "}
                {pair.kind === "same_snapshot"
                  ? "Одинаковый дайджест"
                  : pair.kind === "same_excerpt"
                    ? "Одинаковая выдержка"
                    : "Сходство текста " + Math.round(pair.similarity * 100) + "%"}
              </li>
            ))}
          </ul>
        ) : (
          <p>В сохранённых выдержках явное сходство не обнаружено.</p>
        )}
        <small>
          Показано до 30 пар. Сходство текста может быть цитированием или общей терминологией, а не
          копированием.
        </small>
      </details>
      <details open>
        <summary>Возможные числовые расхождения ({review.differenceCount})</summary>
        {review.differences.length ? (
          review.differences.map((pair, i) => (
            <div key={i}>
              <p>
                {link(pair.left)} / {link(pair.right)}: {pair.leftValue} и {pair.rightValue}{" "}
                {pair.unit}
              </p>
              <blockquote>{pair.leftQuote}</blockquote>
              <blockquote>{pair.rightQuote}</blockquote>
            </div>
          ))
        ) : (
          <p>Расхождений по строгому шаблону не обнаружено.</p>
        )}
        <p className={styles.muted}>
          Сопоставляются только одинаковые формулировки с одним явным числом и одинаковой единицей.
          Не сравниваются даты, сложные диапазоны и разные единицы. Проверьте период, контекст и
          методику; система не выбирает победителя. Показано до 30 пар.
        </p>
      </details>
    </section>
  );
}
