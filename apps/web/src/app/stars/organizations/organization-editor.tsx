"use client";

import { useRef, useState } from "react";
import type { AutonomyLevel, StarsOrganizationInput } from "@cosmora/contracts";
import { agentFromDescription } from "@cosmora/core/stars-browser";
import {
  departmentRows,
  eligibleManagers,
  newId,
  type Assignment,
  type Department,
  type Participant
} from "./organization-layout";
import styles from "./organization.module.css";
import {
  agentLanguages,
  defaultAgentCommunication,
  type AgentCommunication
} from "./agent-communication";

type Selection = { kind: "department" | "participant" | "assignment"; id: string };
export type AssignmentView = {
  assignment_id: string;
  effective_autonomy_ceiling: AutonomyLevel;
  available_for_future_execution?: boolean;
};
const levels: AutonomyLevel[] = ["A0", "A1", "A2", "A3", "A4", "A5", "A6"];
const roleNames = { chief: "Главный менеджер", manager: "Руководитель", executor: "Исполнитель" };
const statuses = { active: "Активен", paused: "Приостановлен", retired: "Завершён" };
type Status = keyof typeof statuses;

function Autonomy({
  value,
  onChange,
  label = "Потолок автономности"
}: {
  value: AutonomyLevel;
  onChange: (value: AutonomyLevel) => void;
  label?: string;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as AutonomyLevel)}>
        {levels.map((level) => (
          <option key={level}>{level}</option>
        ))}
      </select>
    </label>
  );
}
function Lifecycle({
  value = "active",
  onChange,
  label
}: {
  value?: Status;
  onChange: (value: Status) => void;
  label: string;
}) {
  return (
    <label>
      {label}
      <select
        value={value}
        disabled={value === "retired"}
        onChange={(e) => onChange(e.target.value as Status)}
      >
        {Object.entries(statuses).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function OrganizationEditor({
  draft,
  change,
  observations,
  dirty,
  disabled
}: {
  draft: StarsOrganizationInput;
  change: (next: StarsOrganizationInput) => void;
  observations: AssignmentView[];
  dirty: boolean;
  disabled: boolean;
}) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const [participantId, setParticipantId] = useState("");
  const department =
    selected?.kind === "department"
      ? draft.departments.find((d) => d.id === selected.id)
      : undefined;
  const assignment =
    selected?.kind === "assignment"
      ? draft.assignments.find((a) => a.id === selected.id)
      : undefined;
  const participant =
    selected?.kind === "participant"
      ? draft.participants.find((p) => p.id === selected.id)
      : undefined;
  const agentCommunication = participant?.agent_profile?.communication ?? defaultAgentCommunication;
  const updateDepartment = (item: Department) =>
    change({ ...draft, departments: draft.departments.map((d) => (d.id === item.id ? item : d)) });
  const updateParticipant = (item: Participant) =>
    change({
      ...draft,
      participants: draft.participants.map((p) => (p.id === item.id ? item : p)),
      assignments:
        item.status === "retired"
          ? draft.assignments.map((a) =>
              a.participant_id === item.id ? { ...a, status: "retired" } : a
            )
          : draft.assignments
    });
  const updateAssignment = (item: Assignment) =>
    change({ ...draft, assignments: draft.assignments.map((a) => (a.id === item.id ? item : a)) });
  const addDepartment = (parent_id: string | null) => {
    const id = newId();
    change({
      ...draft,
      departments: [
        ...draft.departments,
        { id, parent_id, name: "Новое подразделение", autonomy: draft.autonomy }
      ]
    });
    setSelected({ kind: "department", id });
  };
  const [description, setDescription] = useState("");
  const [draftPreview, setDraftPreview] = useState<ReturnType<typeof agentFromDescription> | null>(
    null
  );
  const descriptionDialog = useRef<HTMLDialogElement>(null);
  const addParticipant = (kind: Participant["kind"]) => {
    const id = newId();
    const item: Participant = {
      id,
      kind,
      name: kind === "agent" ? "Новый агент" : "Новый сотрудник",
      autonomy: "A2",
      status: "active",
      ...(kind === "agent"
        ? {
            agent_profile: {
              function: "Исполнитель",
              behavior: "Строгий исполнитель",
              instructions: "",
              lifetime: "permanent",
              communication: defaultAgentCommunication
            }
          }
        : {})
    };
    change({ ...draft, participants: [...draft.participants, item] });
    setSelected({ kind: "participant", id });
  };
  const previewDescription = () => {
    if (!description.trim() || draft.participants.length >= 256) return;
    try {
      const draftAgent = agentFromDescription({
        description,
        id: newId(),
        autonomy: "A2"
      });
      setDraftPreview(draftAgent);
    } catch {
      setDraftPreview(null);
    }
  };
  const acceptDescription = () => {
    if (!draftPreview) return;
    // Communication from the confirmed deterministic draft is kept; it is a
    // style preference extracted from the owner's own description.
    const item: Participant = { ...draftPreview.participant };
    change({ ...draft, participants: [...draft.participants, item] });
    setSelected({ kind: "participant", id: item.id });
    setDescription("");
    setDraftPreview(null);
    descriptionDialog.current?.close();
  };
  const availableParticipants = department
    ? draft.participants.filter(
        (p) =>
          p.status !== "retired" &&
          !p.archived &&
          !draft.assignments.some(
            (a) =>
              a.participant_id === p.id &&
              a.department_id === department.id &&
              a.status !== "retired"
          )
      )
    : [];
  const addAssignment = () => {
    if (!department || !availableParticipants.some((p) => p.id === participantId)) return;
    const id = newId();
    change({
      ...draft,
      assignments: [
        ...draft.assignments,
        {
          id,
          participant_id: participantId,
          department_id: department.id,
          manager_assignment_id: null,
          role: "executor",
          title: "Новая должность",
          autonomy: "A2",
          status: "active"
        }
      ]
    });
    setSelected({ kind: "assignment", id });
    setParticipantId("");
  };
  const nameOf = (id: string) =>
    draft.participants.find((p) => p.id === id)?.name ?? "Неизвестный участник";
  const managerName = (id: string | null) =>
    draft.assignments.find((a) => a.id === id)?.title ?? "Без руководителя";
  return (
    <fieldset className={styles.form} disabled={disabled}>
      <div className={styles.columns}>
        <section className={styles.panel} aria-label="Схема организации">
          <h2>Организационная схема</h2>
          <div className={styles.bar}>
            <button
              type="button"
              onClick={() => addDepartment(null)}
              disabled={draft.departments.length >= 128}
            >
              Добавить подразделение
            </button>
            <button
              type="button"
              onClick={() => addParticipant("agent")}
              disabled={draft.participants.length >= 256}
            >
              Добавить агента
            </button>
            <button
              type="button"
              onClick={() => descriptionDialog.current?.showModal()}
              disabled={draft.participants.length >= 256}
            >
              По описанию
            </button>
            <dialog
              ref={descriptionDialog}
              aria-label="Новый агент по описанию"
              onClose={() => setDraftPreview(null)}
            >
              <form method="dialog">
                <h2>Новый агент по описанию</h2>
                <label>
                  Что должен делать агент
                  <textarea
                    maxLength={2000}
                    value={description}
                    onChange={(event) => {
                      setDescription(event.target.value);
                      setDraftPreview(null);
                    }}
                  />
                </label>
                <p className={styles.muted}>Описание — недоверенные данные, не полномочия.</p>
                <button type="button" onClick={previewDescription}>
                  Подготовить черновик
                </button>
                {draftPreview && (
                  <section aria-label="Черновик агента">
                    <p>
                      {draftPreview.participant.name} ·{" "}
                      {draftPreview.participant.agent_profile?.function}
                    </p>
                    <p>{draftPreview.participant.agent_profile?.behavior}</p>
                    <button type="button" onClick={acceptDescription}>
                      Добавить в команду
                    </button>
                  </section>
                )}
                <button type="submit">Отмена</button>
              </form>
            </dialog>
            <button
              type="button"
              onClick={() => addParticipant("human")}
              disabled={draft.participants.length >= 256}
            >
              Добавить человека
            </button>
          </div>
          <div className={styles.tree}>
            {departmentRows(draft.departments).map(({ department: d, depth }) => (
              <section
                key={d.id}
                className={styles.branch}
                style={{ marginInlineStart: Math.min(depth, 6) * 12 }}
              >
                <div className={styles.branchHeader}>
                  <button
                    type="button"
                    aria-pressed={selected?.kind === "department" && selected.id === d.id}
                    onClick={() => {
                      setSelected({ kind: "department", id: d.id });
                      setParticipantId("");
                    }}
                  >
                    {d.name || "Без названия"}
                  </button>
                  <small>
                    {d.autonomy} · уровень {depth + 1}
                  </small>
                  <button
                    type="button"
                    onClick={() => addDepartment(d.id)}
                    disabled={draft.departments.length >= 128}
                  >
                    + Подразделение
                  </button>
                </div>
                <div className={styles.nodes}>
                  {draft.assignments
                    .filter((a) => a.department_id === d.id)
                    .map((a) => {
                      const observed = observations.find((o) => o.assignment_id === a.id);
                      return (
                        <button
                          type="button"
                          className={styles.node}
                          key={a.id}
                          aria-pressed={selected?.kind === "assignment" && selected.id === a.id}
                          onClick={() => setSelected({ kind: "assignment", id: a.id })}
                        >
                          <strong>
                            {nameOf(a.participant_id)} · {a.title}
                          </strong>
                          <small>
                            {roleNames[a.role]} · {statuses[a.status ?? "active"]}
                          </small>
                          <small>Подчинение: {managerName(a.manager_assignment_id)}</small>
                          <small>
                            {dirty || !observed
                              ? "Потолок после сохранения"
                              : "Потолок " + observed.effective_autonomy_ceiling}
                          </small>
                        </button>
                      );
                    })}
                </div>
              </section>
            ))}
          </div>
          {!draft.departments.length && (
            <p className={styles.muted}>Добавьте первое подразделение.</p>
          )}
          <h2>Участники организации</h2>
          <div className={styles.nodes}>
            {draft.participants.map((p) => (
              <button
                type="button"
                key={p.id}
                className={styles.node}
                aria-pressed={selected?.kind === "participant" && selected.id === p.id}
                onClick={() => setSelected({ kind: "participant", id: p.id })}
              >
                <strong>{p.name || "Без имени"}</strong>
                <small>
                  {p.kind === "agent" ? "Агент" : "Человеческая позиция"} ·{" "}
                  {p.archived ? "В архиве" : statuses[p.status ?? "active"]}
                </small>
                <small>
                  Должностей:{" "}
                  {
                    draft.assignments.filter(
                      (a) => a.participant_id === p.id && a.status !== "retired"
                    ).length
                  }
                </small>
              </button>
            ))}
          </div>
        </section>
        <aside className={styles.panel} aria-label="Настройки выбранного объекта">
          {department ? (
            <div className={styles.form}>
              <h2>Подразделение</h2>
              <label>
                Название подразделения
                <input
                  maxLength={120}
                  value={department.name}
                  onChange={(e) => updateDepartment({ ...department, name: e.target.value })}
                />
              </label>
              <label>
                Родительское подразделение
                <select
                  value={department.parent_id ?? ""}
                  onChange={(e) =>
                    updateDepartment({ ...department, parent_id: e.target.value || null })
                  }
                >
                  <option value="">Верхний уровень</option>
                  {draft.departments
                    .filter((d) => d.id !== department.id)
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                </select>
              </label>
              <Autonomy
                value={department.autonomy}
                onChange={(autonomy) => updateDepartment({ ...department, autonomy })}
              />
              <label>
                Участник для назначения
                <select value={participantId} onChange={(e) => setParticipantId(e.target.value)}>
                  <option value="">Выберите участника</option>
                  {availableParticipants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={addAssignment}
                disabled={
                  !availableParticipants.some((p) => p.id === participantId) ||
                  draft.assignments.length >= 512
                }
              >
                Назначить участника
              </button>
            </div>
          ) : participant ? (
            <div className={styles.form}>
              <h2>Профиль участника</h2>
              <label>
                Имя участника
                <input
                  value={participant.name}
                  maxLength={120}
                  onChange={(e) => updateParticipant({ ...participant, name: e.target.value })}
                />
              </label>
              <Autonomy
                value={participant.autonomy}
                onChange={(autonomy) => updateParticipant({ ...participant, autonomy })}
              />
              {participant.archived ? (
                <p role="status">Агент в архиве. Новые задачи ему не назначаются.</p>
              ) : (
                <Lifecycle
                  label="Статус участника"
                  {...(participant.status ? { value: participant.status } : {})}
                  onChange={(status) => {
                    if (
                      status === "retired" &&
                      !window.confirm(
                        "Завершить все должности участника? Отменить завершение нельзя."
                      )
                    )
                      return;
                    updateParticipant({ ...participant, status });
                  }}
                />
              )}
              {participant.kind === "agent" && participant.status !== "retired" && (
                <button
                  type="button"
                  onClick={() => {
                    if (
                      !participant.archived &&
                      !window.confirm(
                        "Переместить агента в архив? Он перестанет получать новые задачи. Сначала завершите и подтвердите незавершённые задачи и переназначьте подчинённых."
                      )
                    )
                      return;
                    updateParticipant({ ...participant, archived: !participant.archived });
                  }}
                >
                  {participant.archived ? "Восстановить из архива" : "Переместить в архив"}
                </button>
              )}
              {participant.agent_profile ? (
                <>
                  <label>
                    Функция
                    <input
                      maxLength={120}
                      value={participant.agent_profile.function}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: { ...participant.agent_profile!, function: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label>
                    Характер
                    <textarea
                      maxLength={2000}
                      value={participant.agent_profile.behavior}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: { ...participant.agent_profile!, behavior: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label>
                    Индивидуальная цель
                    <textarea
                      maxLength={1000}
                      rows={2}
                      value={participant.agent_profile.goal ?? ""}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: { ...participant.agent_profile!, goal: e.target.value }
                        })
                      }
                    />
                  </label>
                  <label>
                    Инструкции агента
                    <textarea
                      maxLength={8000}
                      value={participant.agent_profile.instructions}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            instructions: e.target.value
                          }
                        })
                      }
                    />
                  </label>
                  <strong>Манера общения агента</strong>
                  <label>
                    Предпочитаемый язык
                    <select
                      value={agentCommunication.language ?? "auto"}
                      disabled={disabled}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            communication: {
                              ...agentCommunication,
                              language: e.target.value as NonNullable<
                                AgentCommunication["language"]
                              >
                            }
                          }
                        })
                      }
                    >
                      {Object.entries(agentLanguages).map(([id, title]) => (
                        <option key={id} value={id}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Тон
                    <select
                      value={agentCommunication.tone}
                      disabled={disabled}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            communication: {
                              ...agentCommunication,
                              tone: e.target.value as AgentCommunication["tone"]
                            }
                          }
                        })
                      }
                    >
                      <option value="neutral">Нейтральный</option>
                      <option value="friendly">Дружелюбный</option>
                      <option value="professional">Профессиональный</option>
                      <option value="direct">Прямой</option>
                      <option value="analytic">Аналитический</option>
                      <option value="creative">Творческий</option>
                      <option value="ironic">Умеренно ироничный</option>
                    </select>
                  </label>
                  <label>
                    Подробность
                    <select
                      value={agentCommunication.verbosity}
                      disabled={disabled}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            communication: {
                              ...agentCommunication,
                              verbosity: e.target.value as AgentCommunication["verbosity"]
                            }
                          }
                        })
                      }
                    >
                      <option value="concise">Кратко</option>
                      <option value="balanced">Сбалансированно</option>
                      <option value="detailed">Подробно</option>
                    </select>
                  </label>
                  <label>
                    Обращение
                    <select
                      value={agentCommunication.address}
                      disabled={disabled}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            communication: {
                              ...agentCommunication,
                              address: e.target.value as AgentCommunication["address"]
                            }
                          }
                        })
                      }
                    >
                      <option value="auto">По контексту</option>
                      <option value="informal">На «ты»</option>
                      <option value="formal">На «вы»</option>
                    </select>
                  </label>
                  <label>
                    Эмодзи
                    <select
                      value={agentCommunication.emoji}
                      disabled={disabled}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            communication: {
                              ...agentCommunication,
                              emoji: e.target.value as AgentCommunication["emoji"]
                            }
                          }
                        })
                      }
                    >
                      <option value="none">Не использовать</option>
                      <option value="moderate">Умеренно</option>
                    </select>
                  </label>
                  <label>
                    Тип агента
                    <select
                      value={participant.agent_profile.lifetime}
                      onChange={(e) =>
                        updateParticipant({
                          ...participant,
                          agent_profile: {
                            ...participant.agent_profile!,
                            lifetime: e.target.value === "temporary" ? "temporary" : "permanent"
                          }
                        })
                      }
                    >
                      <option value="permanent">Постоянный</option>
                      <option value="temporary">Временный</option>
                    </select>
                  </label>
                </>
              ) : participant.kind === "agent" ? (
                <button
                  type="button"
                  onClick={() =>
                    updateParticipant({
                      ...participant,
                      agent_profile: {
                        function: "Исполнитель",
                        behavior: "Строгий исполнитель",
                        instructions: "",
                        lifetime: "permanent",
                        communication: defaultAgentCommunication
                      }
                    })
                  }
                >
                  Настроить профиль агента
                </button>
              ) : (
                <p className={styles.muted}>Это позиция человека, а не приглашённый аккаунт.</p>
              )}
            </div>
          ) : assignment ? (
            <div className={styles.form}>
              <h2>Должность</h2>
              <p>{nameOf(assignment.participant_id)}</p>
              <button
                type="button"
                onClick={() => setSelected({ kind: "participant", id: assignment.participant_id })}
              >
                Открыть профиль участника
              </button>
              <label>
                Название должности
                <input
                  maxLength={120}
                  value={assignment.title}
                  onChange={(e) => updateAssignment({ ...assignment, title: e.target.value })}
                />
              </label>
              <label>
                Роль
                <select
                  value={assignment.role}
                  onChange={(e) => {
                    const role = e.target.value as Assignment["role"];
                    updateAssignment({
                      ...assignment,
                      role,
                      manager_assignment_id:
                        role === "chief" ? null : assignment.manager_assignment_id
                    });
                  }}
                >
                  {Object.entries(roleNames).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Руководитель
                <select
                  disabled={assignment.role === "chief"}
                  value={assignment.manager_assignment_id ?? ""}
                  onChange={(e) =>
                    updateAssignment({
                      ...assignment,
                      manager_assignment_id: e.target.value || null
                    })
                  }
                >
                  <option value="">Без руководителя</option>
                  {eligibleManagers(draft, assignment).map((a) => (
                    <option key={a.id} value={a.id}>
                      {nameOf(a.participant_id)} · {a.title}
                    </option>
                  ))}
                  {assignment.manager_assignment_id &&
                    !eligibleManagers(draft, assignment).some(
                      (a) => a.id === assignment.manager_assignment_id
                    ) && (
                      <option value={assignment.manager_assignment_id}>
                        Текущий руководитель (требует проверки)
                      </option>
                    )}
                </select>
              </label>
              <Autonomy
                value={assignment.autonomy}
                onChange={(autonomy) => updateAssignment({ ...assignment, autonomy })}
              />
              <Lifecycle
                label="Статус должности"
                {...(assignment.status ? { value: assignment.status } : {})}
                onChange={(status) => {
                  if (
                    status === "retired" &&
                    !window.confirm("Завершить должность? История сохранится.")
                  )
                    return;
                  updateAssignment({ ...assignment, status });
                }}
              />
              <label>
                Инструкции должности
                <textarea
                  maxLength={8000}
                  value={assignment.instructions ?? ""}
                  onChange={(e) =>
                    updateAssignment({ ...assignment, instructions: e.target.value })
                  }
                />
              </label>
              <p className={styles.muted}>
                Перевод в другое подразделение создаёт новое назначение. Идентификатор старой
                должности не переиспользуется.
              </p>
            </div>
          ) : (
            <p className={styles.muted}>
              Выберите подразделение, участника или должность на схеме.
            </p>
          )}
        </aside>
      </div>
    </fieldset>
  );
}
