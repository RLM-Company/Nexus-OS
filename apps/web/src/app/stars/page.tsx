"use client";
import { orderMoney } from "../order-money";
import { Companion } from "../companion";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { startVisibleReadPolling } from "../visible-read-poller";
import { acceptsStarsProgress } from "../task-runtime-evidence";
import styles from "./stars.module.css";
import { StarsExecution, type MissionExecution } from "./stars-execution";
import { StarsMap, starsStatus } from "./stars-map";
import { StarsOrgPanel } from "./stars-org-panel";
import { VoiceComposer } from "../voice/voice-composer";
import { readMeetingStarsDraft, type MeetingStarsDraft } from "../voice/meeting-stars-handoff";

import { TabExcerpt } from "./tab-excerpt";
type Project = {
  id: string;
  title: string;
  status: string;
  membership_role?: "editor" | "viewer" | "owner";
};

type MissionAgent = {
  id: string;
  role: "manager" | "executor" | "senior";
  task: string;
  status: string;
  context_scopes: string[];
  replaced_by?: string | null;
  handoff?: string | null;
};
type Mission = MissionExecution & {
  id: string;
  team_scope: string;
  admission_goal?: string;
  order_review?: {
    order_id: string;
    line_count: number;
    total_kopecks: number;
    shortages: number;
    unknown: number;
  };
  version: number;
  goal: string;
  stage: string;
  agents: MissionAgent[];
  dependencies: Record<string, string[]>;
  messages: Array<{ id: string; from: string; to: string; text: string; at: number }>;
  results: Array<{ agent_id: string; summary: string; verification: string }>;
  combined_result: string | null;
  question: string | null;
};

function orderCaption(order: NonNullable<Mission["order_review"]>, id: string) {
  return (
    "Заказ " +
    order.order_id +
    " · " +
    orderMoney(order.total_kopecks) +
    " · сверка " +
    id.slice(-8)
  );
}

class StarsRequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const POST = async <T,>(url: string, body: unknown): Promise<T> => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new StarsRequestError(response.status, detail?.error ?? "REQUEST_FAILED");
  }
  return response.json() as Promise<T>;
};

const defaultGoal = "Сравнить предложения поставщиков";
const lostMessageReceipt = "Подтверждение потеряно. Проверьте доставку перед следующей отправкой.";
const unconfirmedMessageReceipt = "Доставка ещё не подтверждена. Проверьте историю миссии.";

type UnconfirmedMessage = {
  mission: string;
  version: number;
  from: string;
  to: string;
  text: string;
};

function hasMessage(mission: Mission | null, message: UnconfirmedMessage) {
  return (
    mission?.id === message.mission &&
    mission.messages.some(
      (entry) =>
        entry.id === `m-${message.version + 1}` &&
        entry.from === message.from &&
        entry.to === message.to &&
        entry.text === message.text
    )
  );
}

function acceptsMissionUpdate(current: Mission, incoming: Mission) {
  const observation = ({ id, version, execution_status }: Mission) => ({
    id,
    version,
    ...(execution_status ? { execution: { graph_id: execution_status.graph_id } } : {}),
    runtime: execution_status?.version == null ? null : { version: execution_status.version }
  });
  return acceptsStarsProgress(observation(current), observation(incoming));
}

function missionUnavailable(status: number) {
  return [401, 403, 404, 410].includes(status);
}

export default function StarsPage() {
  const [mission, setMission] = useState<Mission | null>(null);
  const [saved, setSaved] = useState<Mission[]>([]);
  const [unavailableMissions, setUnavailableMissions] = useState(() => new Set<string>());
  const [scope, setScope] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [creating, setCreating] = useState(false);
  const [goal, setGoal] = useState(defaultGoal);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<{ mission: string; agent: string } | null>(null);
  const selected = selection?.mission === mission?.id ? (selection?.agent ?? null) : null;
  const [sending, setSending] = useState(false);
  const mutation = useRef(false);
  const unknownMessage = useRef<UnconfirmedMessage | null>(null);
  const [address, setAddress] = useState("");
  const [replacement, setReplacement] = useState("");
  const [readIssue, setReadIssue] = useState("");
  const [meetingDraft, setMeetingDraft] = useState("");
  const handoff = useRef<MeetingStarsDraft | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    if (handoff.current === undefined) handoff.current = readMeetingStarsDraft();
    const draft = handoff.current;
    void fetch("/api/v1/projects", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data = (await response.json()) as { items?: Project[] };
        if (controller.signal.aborted) return;
        setProjects(
          (data.items ?? []).filter(
            ({ membership_role }) => !membership_role || membership_role === "owner"
          )
        );
        if (!draft || !data.items?.some(({ id }) => id === draft.projectId)) return;
        const source = await fetch(`/api/v1/meetings/${encodeURIComponent(draft.meetingId)}`, {
          cache: "no-store",
          signal: controller.signal
        });
        if (!source.ok) throw Error();
        const meeting = (await source.json()) as { status: string; tasks: { text: string }[] };
        const task = meeting.tasks?.[draft.taskIndex]?.text;
        if (
          controller.signal.aborted ||
          handoff.current !== draft ||
          meeting.status !== "ended" ||
          !task?.trim()
        )
          return;
        setScope((current) => current || draft.projectId);
        setGoal((current) => (current === defaultGoal ? task : current));
        setMeetingDraft(
          "Поручение из итогов тестовой встречи. Проверьте проект и текст перед запуском."
        );
      })
      .catch(() => {
        if (draft && !controller.signal.aborted)
          setMeetingDraft("Сохранённое поручение встречи недоступно.");
      });
    const params = new URLSearchParams(window.location.search);
    const chosen = params.get("mission");
    const agent = params.get("agent");
    if (chosen && agent) setSelection({ mission: chosen, agent });
    void fetch("/api/v1/stars/missions", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("MISSION_LIST_UNAVAILABLE");
        const { items } = (await response.json()) as { items: Mission[] };
        if (!controller.signal.aborted) {
          setSaved(items);
          if (!chosen) setMission((current) => current ?? items[0] ?? null);
        }
      })
      .catch(() => undefined);
    if (chosen) {
      void fetch("/api/v1/stars/missions/" + encodeURIComponent(chosen), {
        cache: "no-store",
        signal: controller.signal
      })
        .then(async (response) => {
          if (controller.signal.aborted) return;
          if (missionUnavailable(response.status)) {
            setUnavailableMissions((current) => new Set(current).add(chosen));
          }
          if (!response.ok) throw new Error("MISSION_UNAVAILABLE");
          const data = (await response.json()) as Mission;
          if (data.id !== chosen) throw new Error("MISSION_MISMATCH");
          if (!controller.signal.aborted) setMission((current) => current ?? data);
        })
        .catch(() => {
          if (!controller.signal.aborted) setReadIssue("Сохранённая миссия недоступна.");
        });
    }
    return () => controller.abort();
  }, []);

  const selectedId = mission?.id;
  useEffect(() => {
    if (!selectedId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("mission") === selectedId) return;
    url.searchParams.set("mission", selectedId);
    url.searchParams.delete("agent");
    window.history.replaceState(window.history.state, "", url);
  }, [selectedId]);

  const missionId = mission?.id;
  useEffect(() => {
    if (!missionId) return;
    return startVisibleReadPolling(
      async (signal) => {
        const response = await fetch(`/api/v1/stars/missions/${encodeURIComponent(missionId)}`, {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
        });
        if (signal.aborted) return;
        if (missionUnavailable(response.status)) {
          setMission((current) => (current?.id === missionId ? null : current));
          setUnavailableMissions((current) => new Set(current).add(missionId));
          setReadIssue("Миссия недоступна.");
          return;
        }
        if (!response.ok) throw new Error("MISSION_READ_FAILED");
        const fresh = (await response.json()) as Mission;
        if (signal.aborted) return;
        if (fresh.id !== missionId) throw new Error("MISSION_READ_MISMATCH");
        setMission((current) =>
          current && acceptsMissionUpdate(current, fresh) ? fresh : current
        );
        setReadIssue("");
      },
      {
        intervalMs: 3000,
        onError: () =>
          setReadIssue("Связь прервана. Показано последнее подтверждённое состояние миссии.")
      }
    );
  }, [missionId]);

  useEffect(() => {
    const unconfirmed = unknownMessage.current;
    if (!unconfirmed || !hasMessage(mission, unconfirmed)) return;
    unknownMessage.current = null;
    if (selected === unconfirmed.to)
      setAddress((current) => (current.trim() === unconfirmed.text ? "" : current));
    setError((current) =>
      current === lostMessageReceipt || current === unconfirmedMessageReceipt ? "" : current
    );
  }, [mission, selected, sending]);

  const selectAgent = (id: string) => {
    if (!mission || (mutation.current && selected !== id)) return;
    setSelection({ mission: mission.id, agent: id });
    if (selected !== id) {
      setAddress("");
      setReplacement("");
    }
    const url = new URL(location.href);
    url.searchParams.set("mission", mission.id);
    url.searchParams.set("agent", id);
    window.history.replaceState(window.history.state, "", url);
  };

  const start = async (draft?: Mission) => {
    const target = draft?.team_scope ?? scope;
    const objective = draft?.goal ?? goal;
    if (!target || creating || !objective.trim()) return;
    setCreating(true);
    setError("");
    setReadIssue("");
    try {
      const created =
        draft ??
        (await POST<Mission>("/api/v1/stars/missions", {
          client_request_id: crypto.randomUUID(),
          team_scope: target,
          goal: objective
        }));
      setMission(created);
      setSaved((items) =>
        items.some(({ id }) => id === created.id) ? items : [created, ...items]
      );
      const planned =
        created.stage === "briefing"
          ? await POST<Mission>(`/api/v1/stars/missions/${created.id}/events`, {
              type: "brief",
              goal: objective,
              expected_version: created.version
            })
          : created;
      setMission(planned);
      setMission(
        await POST<Mission>(`/api/v1/stars/missions/${created.id}/events`, {
          type: "plan",
          agents: [
            {
              id: "manager",
              role: "manager",
              task: "Собрать итог и проверить результаты",
              context_scopes: [target]
            },
            {
              id: "extractor",
              role: "executor",
              task: "Извлечь предложения из разрешённых файлов",
              context_scopes: [target]
            },
            {
              id: "reviewer",
              role: "executor",
              task: "Сверить комплектность и расходы",
              context_scopes: [target]
            }
          ],
          dependencies: { manager: ["extractor", "reviewer"] },
          expected_version: planned.version
        })
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось создать миссию");
    } finally {
      setCreating(false);
    }
  };

  const readMission = async (id: string) => {
    const response = await fetch(`/api/v1/stars/missions/${encodeURIComponent(id)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const fresh = (await response.json()) as Mission;
    if (fresh.id !== id) return null;
    setMission((current) => (current && acceptsMissionUpdate(current, fresh) ? fresh : current));
    return fresh;
  };

  const event = async (body: Record<string, unknown>) => {
    if (!mission || mutation.current) return false;
    mutation.current = true;
    setSending(true);
    setError("");
    try {
      const updated = await POST<Mission>(
        `/api/v1/stars/missions/${encodeURIComponent(mission.id)}/events`,
        {
          ...body,
          expected_version: mission.version
        }
      );
      if (updated.id !== mission.id || updated.version <= mission.version)
        throw new StarsRequestError(409, "Не удалось подтвердить изменение.");
      setMission((current) =>
        current && acceptsMissionUpdate(current, updated) ? updated : current
      );
      return true;
    } catch (cause) {
      const fresh = await readMission(mission.id).catch(() => null);
      if (
        body.type === "message" &&
        (!(cause instanceof StarsRequestError) || cause.status >= 500)
      ) {
        const { from, to, text } = body as { from: string; to: string; text: string };
        const message = { mission: mission.id, version: mission.version, from, to, text };
        if (hasMessage(fresh, message)) return true;
        unknownMessage.current = message;
        setError(lostMessageReceipt);
      } else {
        setError(
          cause instanceof StarsRequestError && cause.status === 409
            ? "Миссия изменилась или действие отклонено. Сверьте текущее состояние."
            : "Не удалось сохранить изменение."
        );
      }
      return false;
    } finally {
      mutation.current = false;
      setSending(false);
    }
  };

  const sendAddress = async () => {
    const agent = mission?.agents?.find(({ id }) => id === selected);
    const manager = mission?.agents?.find(
      ({ role, status }) => role === "manager" && status !== "replaced"
    );
    if (!mission || !agent || !manager || !address.trim() || mutation.current) return;
    const uncertain = unknownMessage.current;
    if (uncertain?.mission === mission.id) {
      mutation.current = true;
      setSending(true);
      try {
        const fresh = await readMission(mission.id).catch(() => null);
        const delivered = hasMessage(fresh, uncertain);
        if (!fresh || (!delivered && fresh.version <= uncertain.version)) {
          setError(unconfirmedMessageReceipt);
          return;
        }
        unknownMessage.current = null;
        if (delivered && selected === uncertain.to && address.trim() === uncertain.text)
          setAddress("");
        setError(delivered ? "" : "Миссия обновилась. Проверьте черновик и повторите отправку.");
      } finally {
        mutation.current = false;
        setSending(false);
      }
      return;
    }
    if (await event({ type: "message", from: manager.id, to: agent.id, text: address.trim() }))
      setAddress("");
  };

  const order =
    mission && mission.admission_goal === mission.goal ? mission.order_review : undefined;
  const selectedAgent = mission?.agents?.find((agent) => agent.id === selected);
  // The initial list request can resolve after a direct read has denied access.
  const availableMissions = saved.filter(({ id }) => !unavailableMissions.has(id));

  return (
    <main className={styles.page} aria-label="Stars — команда агентов">
      <h1 className="k-stars-title">
        <Companion />
        Stars
      </h1>
      <Link href="/stars/organizations">Организации · конструктор команд</Link>
      <section className={styles.setup}>
        <label>
          Проект команды
          <select
            value={scope}
            onChange={(e) => {
              handoff.current = null;
              setScope(e.target.value);
            }}
          >
            <option value="">Выберите проект</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Поручение
          <input
            value={goal}
            onChange={(e) => {
              handoff.current = null;
              setGoal(e.target.value);
            }}
          />
        </label>
        <VoiceComposer
          key={scope}
          disabled={creating || !scope}
          onInsert={(text) => {
            handoff.current = null;
            setGoal((current) => (current ? `${current} ${text}` : text));
          }}
        />
        {meetingDraft && <p role="status">{meetingDraft}</p>}
        <button
          type="button"
          disabled={creating || !scope || !goal.trim()}
          onClick={() => void start()}
        >
          Начать миссию
        </button>
      </section>
      {availableMissions.length > 0 && (
        <label className={styles.setup}>
          Сохранённые миссии
          <select
            value={mission?.id ?? ""}
            onChange={(event) => {
              if (event.target.value)
                window.location.assign("/stars?mission=" + encodeURIComponent(event.target.value));
            }}
          >
            <option value="">Выберите миссию</option>
            {availableMissions.map(({ id, goal, order_review, admission_goal }) => (
              <option
                key={id}
                value={id}
                label={
                  order_review && admission_goal === goal
                    ? orderCaption(order_review, id)
                    : goal || id
                }
              />
            ))}
          </select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {readIssue && <p role="alert">{readIssue}</p>}
      {mission && (
        <>
          {order ? (
            <section className={styles.orderPlan} aria-label="План сверки заказа">
              <strong>{orderCaption(order, mission.id)}</strong>
              <p>
                Строк в заказе — {order.line_count}. Артикулов с нехваткой — {order.shortages}. Без
                данных об остатках — {order.unknown}.
              </p>
              <p>
                {mission.stage === "working" && !mission.execution && !mission.execution_status
                  ? "План готов. Команда ещё не запущена."
                  : starsStatus(mission.execution_status?.status ?? mission.stage)}
              </p>
              <details>
                <summary>Задание и распределение работы</summary>
                <ul>
                  {mission.agents.map((agent) => (
                    <li key={agent.id}>
                      <strong>
                        {agent.role === "manager"
                          ? "Менеджер"
                          : agent.id === "pricing"
                            ? "Суммы"
                            : agent.id === "stock"
                              ? "Остатки"
                              : agent.id}
                      </strong>{" "}
                      — {agent.task}
                    </li>
                  ))}
                </ul>
                <p className={styles.orderText}>{mission.goal}</p>
              </details>
            </section>
          ) : (
            <section className={styles.summary}>
              <strong>{mission.goal}</strong>
              <span>стадия: {starsStatus(mission.execution_status?.status ?? mission.stage)}</span>
              <span>версия: {mission.version}</span>
            </section>
          )}
          {!mission.project_role &&
            (mission.stage === "briefing" || mission.stage === "planning") &&
            !mission.execution && (
              <button
                type="button"
                disabled={creating || !mission.goal.trim()}
                onClick={() => void start(mission)}
              >
                Подготовить план сохранённой миссии
              </button>
            )}
          {!mission.project_role && (
            <StarsOrgPanel key={mission.team_scope} scope={mission.team_scope} />
          )}
          <StarsExecution
            key={mission.id}
            mission={mission}
            projectDraft={projects.some(
              ({ id, status }) => id === mission.team_scope && status === "DRAFT"
            )}
            selected={selected}
            onSelect={selectAgent}
            onBound={(bound) => {
              setMission((current) =>
                current && acceptsMissionUpdate(current, bound) ? bound : current
              );
            }}
          />
          {!mission.execution_status && (
            <>
              <StarsMap
                key={mission.id}
                agents={mission.agents.map((agent) => ({
                  ...agent,
                  title: agent.id,
                  detail: agent.task
                }))}
                dependencies={mission.dependencies}
                selected={selected}
                onSelect={selectAgent}
              >
                {selectedAgent?.context_scopes.length ? (
                  <p>Области контекста в плане · {selectedAgent.context_scopes.join(", ")}</p>
                ) : null}
                {selectedAgent?.replaced_by && <p>Замена · {selectedAgent.replaced_by}</p>}
                {selectedAgent?.handoff && <p>Переданное поручение · {selectedAgent.handoff}</p>}
              </StarsMap>
              <section className={styles.work}>
                <h2>Текущая работа</h2>
                <ul>
                  {mission.results.map((result) => (
                    <li key={result.agent_id}>
                      {result.agent_id}: {result.summary} — проверка: {result.verification}
                    </li>
                  ))}
                </ul>
                {mission.combined_result && <p>Общий итог: {mission.combined_result}</p>}
                {mission.question && <p role="status">Вопрос: {mission.question}</p>}
                {mission.messages.length > 0 && (
                  <ul aria-label="История сообщений команды">
                    {mission.messages.map((message) => (
                      <li key={message.id}>
                        {message.from} → {message.to}: {message.text}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {selectedAgent && (
                <section className={styles.address}>
                  <h2>Обращение к {selectedAgent.id}</h2>
                  {!mission.project_role && !sending && selectedAgent.status !== "replaced" && (
                    <TabExcerpt
                      key={JSON.stringify([mission.id, selectedAgent.id])}
                      mission={mission.id}
                      agent={selectedAgent.id}
                      goal={address}
                      remaining={4000 - address.length - (address ? 1 : 0)}
                      append={(text) => setAddress((prev) => (prev ? prev + " " + text : text))}
                    />
                  )}
                  <input
                    aria-label="Сообщение участнику"
                    maxLength={4000}
                    disabled={sending}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Новое указание агенту"
                  />
                  <button
                    type="button"
                    disabled={sending || !address.trim() || selectedAgent.status === "replaced"}
                    onClick={() => void sendAddress()}
                  >
                    Отправить
                  </button>
                  <button type="button" onClick={() => void event({ type: "pause" })}>
                    Пауза
                  </button>
                  <button type="button" onClick={() => void event({ type: "resume" })}>
                    Продолжить
                  </button>
                  <button type="button" onClick={() => void event({ type: "cancel" })}>
                    Отмена
                  </button>
                  <input
                    value={replacement}
                    onChange={(e) => setReplacement(e.target.value)}
                    placeholder="ID заменяющего агента"
                    aria-label="ID заменяющего агента"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void event({ type: "fail", agent_id: selected, reason: "owner_stop" })
                    }
                  >
                    Остановить агента
                  </button>
                  <button
                    type="button"
                    disabled={!replacement.trim()}
                    onClick={() =>
                      void event({
                        type: "replace",
                        failed_agent_id: selected,
                        replacement_id: replacement.trim()
                      })
                    }
                  >
                    Заменить
                  </button>
                  <button type="button" onClick={() => void event({ type: "resume" })}>
                    Повторить
                  </button>
                </section>
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
