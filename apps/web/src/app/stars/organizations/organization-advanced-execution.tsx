"use client";

import { useState } from "react";
import type {
  OrganizationMessage,
  OrganizationMessagePage,
  OrganizationQualityReport,
  OrganizationTaskPlanView,
  StarsOrganization,
  WorkDag
} from "@cosmora/contracts";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { statuses } from "./organization-task-status";
import styles from "./organization.module.css";

type Candidate = { assignment_id: string; name: string; title: string };
type QualityResult = {
  work_id: string;
  status: string;
  report: OrganizationQualityReport | null;
  artifact_sha256?: string;
  owner_accepted: false;
};
const operations = [
  ["communication", "Запуск с межагентной связью"],
  ["wait", "Ожидание ответа агента"],
  ["cancel-wait", "Отмена ожидания"],
  ["delegate", "Подготовить предложение менеджера"],
  ["creation", "Предложение новых поручений"],
  ["apply-delegation", "Применить делегирование"],
  ["apply-task-creation", "Принять новые поручения"],
  ["arm-coordination", "Разрешить автоматическое делегирование"],
  ["cancel-coordination", "Отозвать допуск делегирования"],
  ["reassign", "Замена исполнителя"],
  ["resume-replacement", "Проверить вложения и продолжить"],
  ["review-result", "Независимая проверка результата"],
  ["quality-result", "Прочитать проверенный отчёт"],
  ["revise-result", "Исправление по проверенному отчёту"]
] as const;
type Operation = (typeof operations)[number][0];

export function OrganizationAdvancedExecution({
  graph,
  organization,
  plan,
  disabled,
  run,
  refresh,
  notify
}: {
  graph: WorkDag;
  organization: StarsOrganization;
  plan: OrganizationTaskPlanView;
  disabled: boolean;
  run: (fn: (signal: AbortSignal) => Promise<void>, mutation?: boolean) => Promise<void>;
  refresh: (signal: AbortSignal) => Promise<void>;
  notify: (message: string) => void;
}) {
  const [op, setOp] = useState<Operation>("communication");
  const [nodeId, setNodeId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inbox, setInbox] = useState<number[]>([]);
  const [sequence, setSequence] = useState("");
  const [journal, setJournal] = useState<OrganizationMessage[]>([]);
  const [candidate, setCandidate] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState(15);
  const [teamExperience, setTeamExperience] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [quality, setQuality] = useState<QualityResult | null>(null);
  const [qualityText, setQualityText] = useState("");
  const [transferIssue, setTransferIssue] = useState("");
  const enc = encodeURIComponent;
  const base = "/api/v1/stars/organizations/" + enc(organization.team_scope);
  const endpoint = base + "/task-plans/" + enc(plan.id);
  const node = graph.nodes.find((n) => n.id === nodeId);
  const source = graph.nodes.find((n) => n.id === sourceId);
  const assignment = graph.organization_stage?.assignments.find((a) => a.node_id === nodeId);
  const positions = organization.configuration.assignments.filter((a) =>
    organization.configuration.participants.some(
      (p) => p.id === a.participant_id && p.kind === "agent"
    )
  );
  const firstWork = node?.attempts[0]?.work_id;
  const lastWork = node?.attempts.at(-1)?.work_id;
  const sourceWork = source?.attempts.at(-1)?.work_id;
  const published =
    source?.artifacts.filter(
      (a) => a.published && a.work_id === sourceWork && a.project_id === graph.project_id
    ) ?? [];
  const ownPublished =
    node?.artifacts.filter(
      (a) => a.published && a.work_id === firstWork && a.project_id === graph.project_id
    ) ?? [];
  const delegation = ownPublished.find((a) => a.name === "organization_delegation.json");
  const creation = ownPublished.find((a) => a.name === "organization_task_creation.json");
  const report = published.find((a) => a.name === "organization_quality.json");
  const freshNode = Boolean(
    node && !node.attempts.length && ["pending", "blocked"].includes(node.status)
  );
  const readable = op === "quality-result";
  const cancellation = op === "cancel-wait" || op === "cancel-coordination";
  const needsSource = op === "review-result" || op === "revise-result";
  const coordination = graph.organization_coordination;
  const request = journal.find(
    (m) => m.sequence === Number(sequence) && m.conversation?.kind === "request"
  );
  const relevantInbox = journal.filter((m) =>
    m.recipients.some((r) => r.assignment_id === assignment?.assignment_id)
  );
  const requestOptions = journal.filter(
    (m) =>
      m.conversation?.kind === "request" &&
      m.author.kind === "agent" &&
      m.author.graph_id === graph.id &&
      m.author.assignment_id === assignment?.assignment_id &&
      node?.depends_on.includes(m.author.node_id)
  );
  const allowed =
    op === "resume-replacement"
      ? Boolean(
          lastWork &&
          node?.blocked_reason === "ORGANIZATION_REPLACEMENT_MATERIALS_UNAVAILABLE" &&
          (!graph.organization_parallel || graph.organization_parallel.status === "running")
        )
      : op === "communication"
        ? freshNode && (selectedIds.length > 0 || inbox.length > 0)
        : op === "wait"
          ? freshNode && Boolean(request && requestOptions.includes(request))
          : op === "cancel-wait"
            ? Boolean(
                node?.organization_wait &&
                ["waiting", "paused"].includes(node.organization_wait.status)
              )
            : op === "delegate" || op === "creation"
              ? freshNode && selectedIds.length > 0
              : op === "apply-delegation"
                ? node?.status === "completed" && Boolean(delegation && firstWork)
                : op === "apply-task-creation"
                  ? node?.status === "completed" && Boolean(creation && firstWork)
                  : op === "arm-coordination"
                    ? Boolean(firstWork && !["failed", "cancelled"].includes(node?.status ?? ""))
                    : op === "cancel-coordination"
                      ? Boolean(
                          coordination &&
                          !coordination.work_ids &&
                          ["armed", "paused"].includes(coordination.status)
                        )
                      : op === "reassign"
                        ? Boolean(
                            lastWork &&
                            candidate &&
                            candidates?.some((c) => c.assignment_id === candidate) &&
                            reason.trim()
                          )
                        : op === "review-result"
                          ? freshNode &&
                            Boolean(
                              sourceWork &&
                              source?.status === "completed" &&
                              node?.depends_on.includes(sourceId) &&
                              selectedIds.length &&
                              reason.trim()
                            )
                          : op === "quality-result"
                            ? Boolean(node?.attempts[0]?.organization_quality)
                            : freshNode &&
                              Boolean(
                                sourceWork &&
                                source?.status === "completed" &&
                                report &&
                                quality?.report?.verdict === "REVISE" &&
                                quality.work_id === sourceWork &&
                                quality.artifact_sha256 === report.sha256
                              );
  const reset = () => {
    setSelectedIds([]);
    setInbox([]);
    setSequence("");
    setCandidate("");
    setCandidates(null);
    setTeamExperience(false);
    setTransferIssue("");
    setSourceId("");
    setReason("");
    setQuality(null);
    setQualityText("");
    setConfirmed(false);
  };
  const changeSelection = (id: string, checked: boolean, cap: number) => {
    setSelectedIds((old) =>
      checked ? [...old.filter((x) => x !== id), id].slice(0, cap) : old.filter((x) => x !== id)
    );
    setConfirmed(false);
  };
  const query = (extra: Record<string, string>) =>
    "?" +
    new URLSearchParams({
      graph_id: graph.id,
      expected_plan_version: String(plan.version),
      expected_organization_version: String(organization.version),
      ...extra
    }).toString();
  const assertFresh = async (signal: AbortSignal) => {
    const fresh = await membershipRequest<WorkDag>(
      "/api/v1/projects/" + enc(graph.project_id) + "/work-dags/" + enc(graph.id),
      signal
    );
    if (
      fresh.id !== graph.id ||
      fresh.version !== graph.version ||
      fresh.project_id !== graph.project_id ||
      fresh.organization_stage?.team_scope !== organization.team_scope ||
      fresh.organization_stage.organization_version !== organization.version ||
      fresh.organization_stage.plan_id !== plan.id ||
      fresh.organization_stage.plan_version !== plan.version
    )
      throw Error("STALE_GRAPH");
  };
  const readQuality = (id: string) =>
    void run(async (signal) => {
      await assertFresh(signal);
      const result = await membershipRequest<QualityResult>(
        endpoint + "/quality-result" + query({ reviewer_node_id: id }),
        signal
      );
      if (!signal.aborted) {
        setQuality(result);
        setQualityText(
          result.report
            ? result.report.verdict + " · " + result.report.summary
            : "Отчёт ещё не опубликован: " + result.status
        );
        setConfirmed(false);
      }
    });
  const submit = () => {
    if (disabled || !allowed || (!readable && !confirmed)) return;
    if (readable) {
      readQuality(nodeId);
      return;
    }
    const common = {
      project_id: graph.project_id,
      graph_id: graph.id,
      expected_graph_version: graph.version,
      expected_plan_version: plan.version,
      expected_organization_version: organization.version,
      confirm: true,
      acknowledge_cost: true
    };
    const stop = { graph_id: graph.id, expected_graph_version: graph.version };
    let suffix: string = op;
    let body: Record<string, unknown> = {};
    switch (op) {
      case "communication":
        suffix = "dispatch";
        body = {
          ...common,
          node_id: nodeId,
          communication: { recipient_assignment_ids: selectedIds, inbox_sequences: inbox }
        };
        break;
      case "delegate":
        suffix = "dispatch";
        body = { ...common, node_id: nodeId, management: { target_node_ids: selectedIds } };
        break;
      case "creation":
        suffix = "dispatch";
        body = { ...common, node_id: nodeId, creation: { assignment_ids: selectedIds } };
        break;
      case "wait":
        body = {
          ...common,
          node_id: nodeId,
          request_sequence: Number(sequence),
          wait_minutes: minutes
        };
        break;
      case "cancel-wait":
        body = { ...stop, node_id: nodeId };
        break;
      case "apply-delegation":
        body = { ...common, manager_work_id: firstWork, artifact_sha256: delegation!.sha256 };
        break;
      case "apply-task-creation":
        body = {
          project_id: graph.project_id,
          graph_id: graph.id,
          expected_graph_version: graph.version,
          expected_plan_version: plan.version,
          expected_organization_version: organization.version,
          confirm: true,
          manager_work_id: firstWork,
          artifact_sha256: creation!.sha256
        };
        break;
      case "arm-coordination":
        body = { ...common, manager_work_id: firstWork, wait_minutes: minutes };
        break;
      case "cancel-coordination":
        body = stop;
        break;
      case "resume-replacement":
        body = { ...common, node_id: nodeId, work_id: lastWork };
        break;
      case "reassign":
        body = {
          ...common,
          node_id: nodeId,
          previous_work_id: lastWork,
          replacement_assignment_id: candidate,
          ...(teamExperience ? { include_team_experience: true } : {}),
          ...(inbox.length ? { inbox_sequences: inbox } : {}),
          reason: reason.trim()
        };
        break;
      case "review-result":
        body = {
          ...common,
          reviewer_node_id: nodeId,
          source_node_id: sourceId,
          source_work_id: sourceWork,
          artifact_refs: published
            .filter((a) => selectedIds.includes(a.id))
            .map((a) => ({ id: a.id, sha256: a.sha256 })),
          criteria: reason.trim(),
          acknowledge_dependency_sharing: true
        };
        break;
      case "revise-result":
        body = {
          ...common,
          revision_node_id: nodeId,
          review_node_id: sourceId,
          review_work_id: sourceWork,
          report_artifact_id: report!.id,
          report_sha256: report!.sha256,
          acknowledge_dependency_sharing: true
        };
        break;
    }
    setConfirmed(false);
    void run(async (signal) => {
      await assertFresh(signal);
      setTransferIssue("");
      let result: Record<string, unknown>;
      try {
        result = await membershipRequest<Record<string, unknown>>(
          endpoint + "/" + suffix,
          signal,
          "POST",
          body
        );
      } catch (error) {
        if (
          op === "reassign" &&
          error instanceof MemberRequestError &&
          error.status === 409 &&
          (error.code === "ORGANIZATION_ARTIFACT_UNAVAILABLE" ||
            error.code === "ORGANIZATION_INBOX_UNAVAILABLE")
        ) {
          if (!signal.aborted) {
            setJournal([]);
            setInbox([]);
            setTransferIssue(
              error.code === "ORGANIZATION_ARTIFACT_UNAVAILABLE"
                ? "Выбранное вложение недоступно или изменилось. Загрузите журнал и выберите материалы заново."
                : "Выбранное сообщение недоступно этому исполнителю. Загрузите журнал и проверьте адресата."
            );
          }
          return;
        }
        if (
          op === "resume-replacement" &&
          error instanceof MemberRequestError &&
          error.status === 409 &&
          error.code === "ORGANIZATION_ARTIFACT_UNAVAILABLE"
        ) {
          if (!signal.aborted)
            setTransferIssue(
              "Исходные вложения по-прежнему недоступны. После их восстановления подтвердите запуск заново."
            );
          return;
        }
        throw error;
      }
      await refresh(signal);
      if (!signal.aborted)
        notify(
          "Сервер подтвердил операцию. " +
            (typeof result.work_id === "string"
              ? "Work: " + result.work_id
              : typeof result.plan_id === "string"
                ? "План: " + result.plan_id
                : "Обновлено состояние графа.")
        );
    }, true);
  };
  const choose = (items: { id: string; label: string }[], cap: number) =>
    items.map((item) => (
      <label key={item.id}>
        <span>
          <input
            type="checkbox"
            checked={selectedIds.includes(item.id)}
            disabled={disabled || (!selectedIds.includes(item.id) && selectedIds.length >= cap)}
            onChange={(e) => changeSelection(item.id, e.target.checked, cap)}
          />{" "}
          {item.label}
        </span>
      </label>
    ));
  const journalButton = (
    <button
      type="button"
      onClick={() =>
        void run(async (signal) => {
          await assertFresh(signal);
          const page = await membershipRequest<OrganizationMessagePage>(base + "/messages", signal);
          if (!signal.aborted) {
            setJournal(
              page.items.filter(
                (m) =>
                  m.team_scope === organization.team_scope &&
                  m.organization_version === organization.version
              )
            );
            setInbox([]);
            setTransferIssue("");
            setSequence("");
            setConfirmed(false);
          }
        })
      }
    >
      Загрузить журнал сообщений
    </button>
  );
  const replacementInbox = journal.filter(
    (message) =>
      message.recipients.some((recipient) => recipient.assignment_id === candidate) &&
      (message.artifacts ?? []).every((file) => file.project_id === graph.project_id)
  );
  return (
    <details className={styles.panel}>
      <summary>Расширенное управление задачами и качеством</summary>
      <fieldset className={styles.form} disabled={disabled}>
        <label>
          Операция
          <select
            value={op}
            onChange={(e) => {
              setOp(e.target.value as Operation);
              setNodeId("");
              reset();
            }}
          >
            {operations.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {op !== "cancel-coordination" && (
          <label>
            Узел графа
            <select
              value={nodeId}
              onChange={(e) => {
                setNodeId(e.target.value);
                reset();
              }}
            >
              <option value="">Выберите задачу</option>
              {graph.nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {(op === "communication" || op === "wait") && (
          <>
            {journalButton}
            {op === "communication" ? (
              <>
                <p>Разрешённые получатели (до 4)</p>
                {choose(
                  positions
                    .filter((a) => a.id !== assignment?.assignment_id)
                    .map((a) => ({ id: a.id, label: a.title })),
                  4
                )}
                <p>Входящие сообщения (до 8)</p>
                {relevantInbox.map((m) => (
                  <label key={m.sequence}>
                    <span>
                      <input
                        type="checkbox"
                        checked={inbox.includes(m.sequence)}
                        disabled={!inbox.includes(m.sequence) && inbox.length >= 8}
                        onChange={(e) => {
                          setInbox((old) =>
                            e.target.checked
                              ? [...old, m.sequence]
                              : old.filter((n) => n !== m.sequence)
                          );
                          setConfirmed(false);
                        }}
                      />{" "}
                      №{m.sequence}: {m.text.slice(0, 160)}
                    </span>
                  </label>
                ))}
              </>
            ) : (
              <label>
                Запрос, ответа на который ждём
                <select
                  value={sequence}
                  onChange={(e) => {
                    setSequence(e.target.value);
                    setConfirmed(false);
                  }}
                >
                  <option value="">Выберите запрос</option>
                  {requestOptions.map((m) => (
                    <option key={m.sequence} value={m.sequence}>
                      №{m.sequence} · {m.text.slice(0, 100)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {op === "delegate" &&
          choose(
            graph.nodes
              .filter((n) => n.id !== nodeId && !n.depends_on.length && !n.attempts.length)
              .map((n) => ({ id: n.id, label: n.title })),
            4
          )}
        {op === "creation" &&
          choose(
            positions
              .filter(
                (a) =>
                  a.role === "executor" && a.manager_assignment_id === assignment?.assignment_id
              )
              .map((a) => ({ id: a.id, label: a.title })),
            8
          )}
        {op === "resume-replacement" && (
          <>
            <p className={styles.muted}>
              Сервер сверит исходные вложения и вернёт поручение в очередь. Для приостановленного
              параллельного плана сначала подтвердите его продолжение.
            </p>
            {transferIssue && <p role="alert">{transferIssue}</p>}
          </>
        )}
        {op === "reassign" && (
          <>
            {node && (
              <p className={styles.muted}>
                {node.title} ·{" "}
                {graph.organization_parallel?.status === "paused" &&
                graph.organization_parallel.node_ids.includes(node.id) &&
                node.blocked_reason === "EXECUTOR_QUEUE"
                  ? "Ожидает подтверждения"
                  : statuses[node.status]}
              </p>
            )}
            {candidates?.length === 0 && (
              <p role="status">Для этой задачи сейчас нет доступных исполнителей на замену.</p>
            )}
            <button
              type="button"
              disabled={!nodeId}
              onClick={() =>
                void run(async (signal) => {
                  const result = await membershipRequest<{
                    graph_version: number;
                    candidates: Candidate[];
                    authorized: false;
                  }>(endpoint + "/reassignment-candidates" + query({ node_id: nodeId }), signal);
                  if (result.graph_version !== graph.version) throw Error("STALE_GRAPH");
                  if (!signal.aborted) {
                    setCandidates(result.candidates);
                    setCandidate("");
                    setConfirmed(false);
                  }
                })
              }
            >
              Получить допустимых исполнителей
            </button>
            <label>
              Новый исполнитель
              <select
                value={candidate}
                onChange={(e) => {
                  setCandidate(e.target.value);
                  setInbox([]);
                  setConfirmed(false);
                }}
              >
                <option value="">Выберите исполнителя</option>
                {candidates?.map((c) => (
                  <option key={c.assignment_id} value={c.assignment_id}>
                    {c.name} · {c.title}
                  </option>
                ))}
              </select>
            </label>
            {candidate && (
              <div>
                {transferIssue && <p role="alert">{transferIssue}</p>}
                {journalButton}
                {replacementInbox.map((message) => (
                  <label key={message.sequence}>
                    <span>
                      <input
                        type="checkbox"
                        checked={inbox.includes(message.sequence)}
                        disabled={!inbox.includes(message.sequence) && inbox.length >= 8}
                        onChange={(e) => {
                          setInbox((current) =>
                            e.target.checked
                              ? [...current, message.sequence]
                              : current.filter((id) => id !== message.sequence)
                          );
                          setConfirmed(false);
                        }}
                      />{" "}
                      №{message.sequence}: {message.text.slice(0, 160)}
                      {message.artifacts?.length
                        ? " · " + message.artifacts.map((file) => file.name).join(", ")
                        : ""}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={teamExperience}
                  onChange={(e) => {
                    setTeamExperience(e.target.checked);
                    setConfirmed(false);
                  }}
                />
                Разрешаю использовать опубликованный опыт связанной команды
              </span>
            </label>
          </>
        )}
        {needsSource && (
          <label>
            {op === "review-result" ? "Проверяемая задача" : "Задача независимой проверки"}
            <select
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value);
                setSelectedIds([]);
                setQuality(null);
                setQualityText("");
                setConfirmed(false);
              }}
            >
              <option value="">Выберите результат</option>
              {graph.nodes
                .filter((n) => n.id !== nodeId && n.status === "completed")
                .map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
            </select>
          </label>
        )}
        {op === "review-result" &&
          choose(
            published.map((a) => ({ id: a.id, label: a.name + " · " + a.sha256.slice(0, 12) })),
            8
          )}
        {op === "revise-result" && (
          <button
            type="button"
            disabled={!sourceId || !report}
            onClick={() => readQuality(sourceId)}
          >
            Проверить отчёт перед исправлением
          </button>
        )}
        {(op === "reassign" || op === "review-result") && (
          <label>
            {op === "reassign" ? "Причина замены" : "Критерии проверки"}
            <textarea
              maxLength={2000}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setConfirmed(false);
              }}
            />
          </label>
        )}
        {(op === "wait" || op === "arm-coordination") && (
          <label>
            Срок разрешения
            <select
              value={minutes}
              onChange={(e) => {
                setMinutes(Number(e.target.value));
                setConfirmed(false);
              }}
            >
              {[5, 15, 30, 60].map((n) => (
                <option key={n} value={n}>
                  {n} мин.
                </option>
              ))}
            </select>
          </label>
        )}
        {node?.organization_wait && (
          <p>
            Ожидание: {node.organization_wait.status} · №{node.organization_wait.request_sequence}
          </p>
        )}
        {coordination && (
          <p>
            Делегирование: {coordination.status} · {coordination.reason ?? coordination.expires_at}
          </p>
        )}
        {qualityText && <p role="status">{qualityText}</p>}
        {quality?.report?.findings.map((f, i) => (
          <p key={i}>
            {f.severity}: {f.text} · {f.artifact_id}
          </p>
        ))}
        {!readable && (
          <label>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {cancellation
                ? "Подтверждаю отзыв допуска"
                : op === "apply-task-creation"
                  ? "Подтверждаю создание плана без запуска"
                  : needsSource
                    ? "Разрешаю передачу выбранных артефактов и расход запросов"
                    : "Подтверждаю выбранное действие и возможный расход модельных запросов"}
            </span>
          </label>
        )}
        <button
          type="button"
          disabled={disabled || !allowed || (!readable && !confirmed)}
          onClick={submit}
        >
          {readable ? "Получить проверенный отчёт" : "Выполнить операцию"}
        </button>
        <p className={styles.muted}>
          Допустимость и полномочия проверяет сервер. Публикация отчёта критиком не означает приёмку
          владельцем. После сбоя обновите граф перед новой попыткой.
        </p>
      </fieldset>
    </details>
  );
}
