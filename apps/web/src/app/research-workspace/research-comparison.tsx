"use client";

import { useState } from "react";
import type { ResearchAnswer, ResearchCitation, ResearchSource } from "@cosmora/core";
import { compareClaims } from "./research-claim-changes";
import styles from "./research-workspace.module.css";

type ResearchSourceStatus = ResearchSource["status"];

export type ResearchSourceSnapshot = Pick<
  ResearchSource,
  | "title"
  | "url"
  | "status"
  | "passages"
  | "content_digest"
  | "checked_at"
  | "failure_reason"
  | "project_source_id"
>;

export type SavedResearch = {
  id: string;
  question: string;
  updated_at: string;
  sources: ResearchSourceSnapshot[];
  answer?: ResearchAnswer | null;
  excluded_source_ids?: string[];
};

function reportCitation(run: SavedResearch, citation: ResearchCitation) {
  return `/research-workspace?run_id=${encodeURIComponent(run.id)}#research-${run.id}-${citation.source_id}-${citation.excerpt_id}`;
}

function compareSources(before: ResearchSourceSnapshot[], after: ResearchSourceSnapshot[]) {
  const previous = new Map(before.map((source) => [source.url, source]));
  const current = new Map(after.map((source) => [source.url, source]));
  return [...new Set([...current.keys(), ...previous.keys()])].flatMap((url) => {
    const oldSource = previous.get(url);
    const newSource = current.get(url);
    const excerptsChanged =
      oldSource &&
      newSource?.status === "read" &&
      (oldSource.passages.length !== newSource.passages.length ||
        oldSource.passages.some((passage, index) => passage !== newSource.passages[index]));
    const reasons = [
      !oldSource ? "Добавлен" : null,
      !newSource ? "Отсутствует в текущем отчёте" : null,
      oldSource && newSource && oldSource.status !== newSource.status
        ? "Изменился статус чтения"
        : null,
      oldSource?.content_digest &&
      newSource?.content_digest &&
      oldSource.content_digest !== newSource.content_digest
        ? "Изменился прочитанный текст"
        : null,
      excerptsChanged ? "Изменились выдержки" : null
    ].filter((reason) => reason !== null);
    return reasons.length ? [{ url, oldSource, newSource, reasons, excerptsChanged }] : [];
  });
}

export function ResearchComparison({
  current,
  candidates,
  statusLabels,
  failureLabel
}: {
  current: SavedResearch;
  candidates: SavedResearch[];
  statusLabels: Record<ResearchSourceStatus, string>;
  failureLabel: (reason: NonNullable<ResearchSource["failure_reason"]>) => string;
}) {
  const [baselineId, setBaselineId] = useState("");
  const baseline = candidates.find((candidate) => candidate.id === baselineId);
  if (!candidates.length) return null;
  const changes = baseline ? compareSources(baseline.sources, current.sources) : [];
  const changedByUrl = new Map(changes.map((change) => [change.url, change]));
  const review = baseline?.answer
    ? [...baseline.answer.summary, ...baseline.answer.disagreements].flatMap((claim) => {
        const citations = claim.citations.flatMap((citation) => {
          const source = baseline.sources[Number(citation.source_id.slice(1)) - 1];
          const quote = source?.passages[Number(citation.excerpt_id.slice(1)) - 1];
          const change = source && changedByUrl.get(source.url);
          if (!source || !quote) return [];
          if (
            source.project_source_id &&
            current.excluded_source_ids?.includes(source.project_source_id)
          )
            return [{ citation, reason: "выдержка исключена из нового отчёта настройкой проекта" }];
          if (!change) return [];
          const next = change.newSource;
          if (!next) return [{ citation, reason: "источника нет в текущем отчёте" }];
          if (next.status !== "read" && next.status !== "duplicate")
            return [{ citation, reason: "страница недоступна для сопоставления" }];
          if (source.content_digest && source.content_digest === next.content_digest) return [];
          return [
            {
              citation,
              reason: next.passages.includes(quote)
                ? "снимок изменился, выдержка сохранена"
                : "выдержки нет среди сохранённых для нового отчёта"
            }
          ];
        });
        return citations.length ? [{ claim, citations }] : [];
      })
    : [];
  return (
    <details className={styles.comparison}>
      <summary>Сравнить источники</summary>
      <label>
        Отчёт для сравнения
        <select value={baseline?.id ?? ""} onChange={(event) => setBaselineId(event.target.value)}>
          <option value="">Выберите отчёт</option>
          {candidates.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.question} · {new Date(candidate.updated_at).toLocaleString("ru")}
            </option>
          ))}
        </select>
      </label>
      {baseline && (
        <>
          <p className={styles.muted}>
            Сравниваются сохранённые данные. В старых отчётах доступны статусы и выдержки.
          </p>
          {changes.length ? (
            <ul>
              {changes.map(({ url, oldSource, newSource, reasons, excerptsChanged }) => (
                <li key={url}>
                  <a href={url} rel="noopener noreferrer" target="_blank">
                    {newSource?.title ?? oldSource?.title}
                  </a>
                  <p>{reasons.join(" · ")}</p>
                  {oldSource && newSource && oldSource.status !== newSource.status && (
                    <p>
                      {statusLabels[oldSource.status]} → {statusLabels[newSource.status]}
                    </p>
                  )}
                  {(
                    [
                      ["Прежний снимок", oldSource],
                      ["Текущий снимок", newSource]
                    ] as const
                  ).map(
                    ([label, snapshot]) =>
                      snapshot && (
                        <p key={label} className={styles.sourceMetadata}>
                          {label} ·{" "}
                          <time dateTime={snapshot.checked_at}>
                            {new Date(snapshot.checked_at).toLocaleString("ru")}
                          </time>
                          {snapshot.content_digest && (
                            <>
                              {" "}
                              · SHA-256 <code>{snapshot.content_digest}</code>
                            </>
                          )}
                          {snapshot.failure_reason && (
                            <> · {failureLabel(snapshot.failure_reason)}</>
                          )}
                        </p>
                      )
                  )}
                  {(excerptsChanged || oldSource?.status !== newSource?.status) &&
                    oldSource &&
                    newSource && (
                      <details>
                        <summary>Сохранённые выдержки</summary>
                        <p>В отчёте для сравнения</p>
                        {oldSource.passages.length ? (
                          oldSource.passages.map((passage, index) => (
                            <blockquote key={index}>{passage}</blockquote>
                          ))
                        ) : (
                          <p>Выдержек нет.</p>
                        )}
                        <p>В текущем отчёте</p>
                        {newSource.passages.length ? (
                          newSource.passages.map((passage, index) => (
                            <blockquote key={index}>{passage}</blockquote>
                          ))
                        ) : (
                          <p>Выдержек нет.</p>
                        )}
                      </details>
                    )}
                </li>
              ))}
            </ul>
          ) : (
            <p>В сохранённых данных различий не найдено.</p>
          )}
          <ClaimChanges baseline={baseline} current={current} />
          {review.length > 0 && (
            <>
              <h4>Прежние выводы для пересмотра</h4>
              <ul>
                {review.map(({ claim, citations }, index) => (
                  <li key={index}>
                    <p>{claim.text}</p>
                    {citations.map(({ citation, reason }) => (
                      <p key={citation.source_id + citation.excerpt_id}>
                        <a href={reportCitation(baseline, citation)}>
                          {citation.source_id}:{citation.excerpt_id}
                        </a>{" "}
                        · {reason}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </details>
  );
}

function ClaimChanges({ baseline, current }: { baseline: SavedResearch; current: SavedResearch }) {
  if (!baseline.answer || !current.answer) return null;
  const changes = compareClaims(baseline, current);
  return (
    <>
      <h4>Что изменилось в выводах</h4>
      {changes.length ? (
        <ul>
          {changes.map(({ label, previous, current: next }, index) => (
            <li key={index}>
              <strong>{label}</strong>
              {(
                [
                  ["Прежний отчёт", baseline, previous],
                  ["Текущий отчёт", current, next]
                ] as const
              ).map(
                ([side, run, claim]) =>
                  claim && (
                    <p key={side}>
                      {claim.text}{" "}
                      {claim.citations.map((citation) => (
                        <a
                          key={`${citation.source_id}:${citation.excerpt_id}`}
                          href={reportCitation(run, citation)}
                        >
                          {side} · {citation.source_id}:{citation.excerpt_id}
                        </a>
                      ))}
                    </p>
                  )
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>Изменений в выводах не найдено.</p>
      )}
    </>
  );
}
