"use client";

import { useState } from "react";
import {
  isStarsOrganizationInput,
  type ManagementProposal,
  type ManagementProposalInput,
  type ManagementTemplate,
  type StarsOrganizationInput
} from "@cosmora/contracts";
import styles from "./organization.module.css";

const templates: Record<ManagementTemplate, string> = {
  auto: "Определить по ключевым словам",
  development: "Разработка",
  operations: "Управление бизнесом",
  marketing: "Маркетинг",
  research: "Исследования"
};
const kinds = {
  organization: "Организация",
  department: "Подразделение",
  participant: "Участник",
  assignment: "Должность"
};

export function ManagementPanel({
  configuration,
  proposal,
  disabled,
  onPreview,
  onDiscard,
  onApply
}: {
  configuration: StarsOrganizationInput;
  proposal: ManagementProposal | null;
  disabled: boolean;
  onPreview: (input: ManagementProposalInput) => void;
  onDiscard: () => void;
  onApply: () => void;
}) {
  const [mode, setMode] = useState<"template" | "candidate">("template");
  const [brief, setBrief] = useState("");
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [template, setTemplate] = useState<ManagementTemplate>("auto");
  const [candidate, setCandidate] = useState("");
  const [issue, setIssue] = useState("");
  function submit() {
    setIssue("");
    if (mode === "template") {
      if (!brief.trim() || !name.trim()) return;
      onPreview({
        source: "template",
        brief: brief.trim(),
        department_name: name.trim(),
        parent_id: parent || null,
        template
      });
      return;
    }
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!isStarsOrganizationInput(parsed)) throw Error();
      onPreview({ source: "candidate", configuration: parsed });
    } catch {
      setIssue("Нужен JSON полной структуры организации, соответствующий контракту.");
    }
  }
  return (
    <section className={styles.panel} aria-label="AI Management">
      <h2>AI Management · предложения по структуре</h2>
      <p className={styles.muted}>
        Шаблонный генератор без вызова модели или импорт предложения менеджера. Никаких запусков
        агентов, приглашений и выдачи прав.
      </p>
      <fieldset className={styles.form} disabled={disabled}>
        <label>
          Источник предложения
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value === "candidate" ? "candidate" : "template");
              onDiscard();
            }}
          >
            <option value="template">Шаблон по описанию</option>
            <option value="candidate">Импорт структуры JSON</option>
          </select>
        </label>
        {mode === "template" ? (
          <>
            <label>
              Поручение менеджеру
              <textarea
                maxLength={2000}
                value={brief}
                onChange={(e) => {
                  setBrief(e.target.value);
                  onDiscard();
                }}
                placeholder="Создать команду разработки интернет-магазина"
              />
            </label>
            <label>
              Имя нового подразделения
              <input
                maxLength={120}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  onDiscard();
                }}
              />
            </label>
            <label>
              Разместить под подразделением
              <select
                value={parent}
                onChange={(e) => {
                  setParent(e.target.value);
                  onDiscard();
                }}
              >
                <option value="">Верхний уровень</option>
                {configuration.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Тип команды
              <select
                value={template}
                onChange={(e) => {
                  setTemplate(e.target.value as ManagementTemplate);
                  onDiscard();
                }}
              >
                {Object.entries(templates).map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setCandidate(JSON.stringify(configuration, null, 2));
                onDiscard();
              }}
            >
              Вставить текущую структуру
            </button>
            <label>
              Предложение менеджера (JSON)
              <textarea
                maxLength={500000}
                value={candidate}
                onChange={(e) => {
                  setCandidate(e.target.value);
                  onDiscard();
                }}
              />
            </label>
          </>
        )}
        <button
          type="button"
          disabled={mode === "template" ? !brief.trim() || !name.trim() : !candidate.trim()}
          onClick={submit}
        >
          Подготовить предложение
        </button>
        {issue && <p className={styles.notice}>{issue}</p>}
        {proposal && (
          <section aria-label="Предлагаемые изменения">
            <h3>Предложение для версии {proposal.base_version}</h3>
            <p>
              {proposal.template ? templates[proposal.template] : "Импортированная структура"} ·{" "}
              {proposal.changes.length} изменений
            </p>
            <ul>
              {proposal.changes.map((change) => (
                <li key={change.kind + ":" + change.id}>
                  {change.operation === "add" ? "Добавить" : "Изменить"}: {kinds[change.kind]} —{" "}
                  {change.name} ({change.fields.join(", ")})
                </li>
              ))}
            </ul>
            <details>
              <summary>Полная предлагаемая структура</summary>
              <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {JSON.stringify(proposal.configuration, null, 2)}
              </pre>
            </details>
            <div className={styles.actions}>
              <button type="button" onClick={onDiscard}>
                Отклонить предложение
              </button>
              <button type="button" className={styles.primary} onClick={onApply}>
                Согласовать и сохранить предложение
              </button>
            </div>
          </section>
        )}
      </fieldset>
      {disabled && (
        <p className={styles.muted}>
          Для управления предложениями нужна актуальная сохранённая структура без ручных правок.
        </p>
      )}
    </section>
  );
}
