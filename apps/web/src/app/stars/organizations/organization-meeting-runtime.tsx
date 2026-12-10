"use client";

import { useState } from "react";
import type {
  CapabilityProfile,
  CapabilityProfileResponse,
  ManagerWork,
  OrganizationMeeting,
  OrganizationMeetingRoundRequest,
  OrganizationMeetingRoundStop,
  OrganizationMeetingResolutionApply,
  OrganizationMeetingResolutionRequest,
  OrganizationMeetingTurnApply,
  OrganizationMeetingTurnRequest,
  StarsOrganization,
  WorkArtifactVersion
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

type View = StarsOrganization & { assignments: AssignmentView[] };
type ProjectChoice = { id: string; title: string };
type Preview = {
  work_id: string;
  artifact: WorkArtifactVersion;
  text: string;
  resolution: boolean;
};
const enc = encodeURIComponent;
const FILE = "organization_meeting_turn.json";

export function OrganizationMeetingRuntime({
  meeting,
  organization,
  disabled,
  run,
  put,
  reload
}: {
  meeting: OrganizationMeeting;
  organization: View;
  disabled: boolean;
  run: (
    fn: (signal: AbortSignal) => Promise<void>,
    failure: (error: unknown) => void
  ) => Promise<void>;
  put: (meeting: OrganizationMeeting) => void;
  reload: () => void;
}) {
  const pinnedProject =
    meeting.automatic_round?.input.project_id ?? meeting.agent_turns?.[0]?.project_id ?? "";
  const [projects, setProjects] = useState<ProjectChoice[]>([]);
  const [project, setProject] = useState(pinnedProject);
  const [profile, setProfile] = useState<CapabilityProfile | null>(null);
  const [works, setWorks] = useState<ManagerWork[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [speaker, setSpeaker] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [rounds, setRounds] = useState(1);
  const [minutes, setMinutes] = useState(15);
  const [cost, setCost] = useState(false);
  const [workId, setWorkId] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [accept, setAccept] = useState(false);
  const [prepare, setPrepare] = useState(false);
  const [stopConfirmed, setStopConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const round = meeting.automatic_round;
  const live =
    meeting.organization_version === organization.version && meeting.protocol.status === "open";
  const runningRound = round?.status === "running";
  const remaining = Math.max(0, 8 - (meeting.agent_turns?.length ?? 0));
  const projectBase = "/api/v1/projects/" + enc(project);
  const endpoint =
    "/api/v1/stars/organizations/" + enc(organization.team_scope) + "/meetings/" + enc(meeting.id);
  const positionName = (id: string) =>
    organization.configuration.assignments.find((a) => a.id === id)?.title ?? id;
  const eligible = (id: string, level: number) => {
    const position = organization.configuration.assignments.find((a) => a.id === id);
    const person = organization.configuration.participants.find(
      (p) => p.id === position?.participant_id
    );
    const view = organization.assignments.find((a) => a.assignment_id === id);
    return (
      person?.kind === "agent" &&
      Boolean(view?.available_for_future_execution) &&
      Number(view?.effective_autonomy_ceiling.slice(1)) >= level
    );
  };
  const speakers = meeting.input.assignment_ids.filter((id) => eligible(id, 2));
  const roundSpeakers = speakers.filter((id) => eligible(id, 4));
  const manager = meeting.input.report_to_assignment_id;
  const managerPosition = organization.configuration.assignments.find((a) => a.id === manager);
  const managerAllowed =
    eligible(manager, 3) &&
    ["chief", "manager"].includes(managerPosition?.role ?? "") &&
    meeting.protocol.claims.length > 0;
  const roundAuthority =
    profile?.project_id === project &&
    Number(profile.base_level.slice(1)) >= 4 &&
    profile.grants.some(
      (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
    );
  const matchingWorks = (items: ManagerWork[], selectedProject: string) =>
    items.filter((w) => {
      const origin = w.dag_binding?.organization_meeting_turn;
      return (
        w.project_id === selectedProject &&
        w.dag_binding?.organization_dispatch === true &&
        w.dag_binding.bound &&
        origin?.meeting_id === meeting.id &&
        origin.project_id === selectedProject &&
        origin.meeting_version === meeting.version &&
        origin.protocol_digest === meeting.protocol.digest &&
        !origin.automatic_round
      );
    });
  const selectedWork = works.find((w) => w.id === workId);
  const checkedWork =
    selectedWork?.status === "completed" &&
    selectedWork.stage === "done" &&
    selectedWork.review?.verdict === "PASS";
  const resetPreview = () => {
    setPreview(null);
    setAccept(false);
    setPrepare(false);
  };
  const reset = () => {
    setLoaded(false);
    setWorks([]);
    setWorkId("");
    setProfile(null);
    setCost(false);
    resetPreview();
  };
  const failure = () => {
    reset();
    setNotice(
      "Операция не подтверждена сервером. Обновите совещание и Work выбранного проекта. Не повторяйте модельный запрос вслепую."
    );
  };
  const execute = (fn: (signal: AbortSignal) => Promise<void>) => {
    if (disabled) return;
    setNotice("");
    void run(fn, failure);
  };
  const loadWork = async (signal: AbortSignal, p: string) => {
    const base = "/api/v1/projects/" + enc(p);
    const [workPage, policy] = await Promise.all([
      membershipRequest<{ items: ManagerWork[] }>(base + "/work", signal),
      membershipRequest<CapabilityProfileResponse>(base + "/autonomy-profile", signal)
    ]);
    if (policy.profile.project_id !== p) throw Error("PROJECT_MISMATCH");
    if (signal.aborted) return;
    const matches = matchingWorks(workPage.items, p);
    setWorks(matches);
    setWorkId(matches[0]?.id ?? "");
    setProfile(policy.profile);
    setLoaded(true);
    setCost(false);
    resetPreview();
  };
  const common = {
    project_id: project,
    expected_meeting_version: meeting.version,
    expected_organization_version: organization.version,
    confirm: true as const
  };
  const start = (kind: "turns" | "resolution") => {
    if (
      !live ||
      runningRound ||
      !loaded ||
      !project ||
      !cost ||
      works.length ||
      (kind === "turns"
        ? !remaining || !speakers.includes(speaker)
        : !managerAllowed || !!meeting.resolution)
    )
      return;
    const input: OrganizationMeetingTurnRequest | OrganizationMeetingResolutionRequest =
      kind === "turns"
        ? { ...common, assignment_id: speaker, acknowledge_cost: true }
        : { ...common, acknowledge_cost: true };
    setCost(false);
    execute(async (signal) => {
      const result = await membershipRequest<{
        plan_id: string;
        graph_id: string;
        work_id: string;
        status: string;
        protocol_updated: false;
      }>(endpoint + "/" + kind, signal, "POST", input);
      if (result.protocol_updated !== false || !result.work_id) throw Error("INVALID_RECEIPT");
      await loadWork(signal, project);
      if (!signal.aborted) {
        setWorkId(result.work_id);
        setNotice("Work принят сервером: " + result.status + ". Протокол не изменён.");
      }
    });
  };
  const read = () => {
    if (!checkedWork || !selectedWork || !live || runningRound) return;
    const id = selectedWork.id;
    resetPreview();
    execute(async (signal) => {
      const work = await membershipRequest<ManagerWork>(projectBase + "/work/" + enc(id), signal);
      if (
        matchingWorks([work], project).length !== 1 ||
        work.status !== "completed" ||
        work.stage !== "done" ||
        work.review?.verdict !== "PASS"
      )
        throw Error("WORK_NOT_VERIFIED");
      const runtime = await membershipRequest<{ artifacts: WorkArtifactVersion[] }>(
        projectBase + "/work/" + enc(id) + "/runtime",
        signal
      );
      const published = runtime.artifacts.filter((a) => a.published);
      const a = published[0];
      if (
        published.length !== 1 ||
        !a ||
        a.name !== FILE ||
        a.work_id !== id ||
        a.project_id !== project ||
        !/^[0-9a-f]{64}$/.test(a.sha256) ||
        a.bytes > 100000
      )
        throw Error("ARTIFACT_MISMATCH");
      const response = await fetch(projectBase + "/work-artifacts/" + enc(a.id) + "/download", {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
      });
      if (!response.ok) throw new MemberRequestError(response.status);
      const bytes = await response.arrayBuffer();
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      if (hash !== a.sha256 || bytes.byteLength !== a.bytes) throw Error("ARTIFACT_HASH_MISMATCH");
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw Error("REPORT_INVALID");
      const resolution = Boolean(work.dag_binding?.organization_meeting_turn?.resolution);
      if (resolution !== ((parsed as { action?: unknown }).action === "resolve"))
        throw Error("REPORT_KIND_MISMATCH");
      if (!signal.aborted)
        setPreview({ work_id: id, artifact: a, text: JSON.stringify(parsed, null, 2), resolution });
    });
  };
  const acceptReport = () => {
    if (!preview || preview.work_id !== workId || !accept || !live || runningRound) return;
    const input: OrganizationMeetingTurnApply | OrganizationMeetingResolutionApply = {
      ...common,
      work_id: preview.work_id,
      artifact_sha256: preview.artifact.sha256,
      ...(preview.resolution ? { prepare_tasks: prepare } : {})
    };
    const resolution = preview.resolution;
    setAccept(false);
    execute(async (signal) => {
      const result = await membershipRequest<OrganizationMeeting>(
        endpoint + (resolution ? "/resolution/accept" : "/turns/accept"),
        signal,
        "POST",
        input
      );
      const receipt = resolution
        ? result.resolution?.receipt
        : result.agent_turns?.find((t) => t.work_id === input.work_id);
      if (
        result.id !== meeting.id ||
        result.organization_version !== organization.version ||
        !receipt ||
        receipt.work_id !== input.work_id ||
        receipt.artifact_sha256 !== input.artifact_sha256 ||
        receipt.meeting_version !== meeting.version
      )
        throw Error("RECEIPT_MISMATCH");
      if (!signal.aborted) {
        put(result);
        reset();
      }
    });
  };
  const selectedParticipants = people.map(
    (id) => organization.configuration.assignments.find((a) => a.id === id)?.participant_id
  );
  const roundAllowed =
    !round &&
    live &&
    loaded &&
    !works.length &&
    !!roundAuthority &&
    people.length >= 2 &&
    people.length <= 4 &&
    people.every((id) => roundSpeakers.includes(id)) &&
    new Set(selectedParticipants).size === people.length &&
    people.length * rounds <= remaining;
  const armRound = () => {
    if (!roundAllowed || !cost || !profile) return;
    const input: OrganizationMeetingRoundRequest = {
      ...common,
      client_request_id: newId(),
      assignment_ids: people,
      rounds,
      expected_policy_version: profile.version,
      expires_at: new Date(Date.now() + minutes * 60000).toISOString(),
      acknowledge_cost: true
    };
    setCost(false);
    execute(async (signal) => {
      const result = await membershipRequest<OrganizationMeeting>(
        endpoint + "/round",
        signal,
        "POST",
        input
      );
      if (
        result.id !== meeting.id ||
        result.automatic_round?.input.client_request_id !== input.client_request_id ||
        result.automatic_round.input.project_id !== project
      )
        throw Error("ROUND_RECEIPT_MISMATCH");
      if (!signal.aborted) put(result);
    });
  };
  const stopRound = () => {
    if (!runningRound || !round || !stopConfirmed) return;
    const input: OrganizationMeetingRoundStop = {
      expected_meeting_version: meeting.version,
      round_id: round.id,
      confirm: true
    };
    setStopConfirmed(false);
    execute(async (signal) => {
      const result = await membershipRequest<OrganizationMeeting>(
        endpoint + "/round/stop",
        signal,
        "POST",
        input
      );
      if (
        result.id !== meeting.id ||
        result.automatic_round?.id !== round.id ||
        result.automatic_round.status !== "stopped"
      )
        throw Error("STOP_RECEIPT_MISMATCH");
      if (!signal.aborted) put(result);
    });
  };

  return (
    <section className={styles.panel} aria-label="Работа агентов на совещании">
      <h3>Участие агентов и итог руководителя</h3>
      <p className={styles.muted}>
        До 8 принятых реплик на совещание. Модельный ответ сначала проверяется независимым критиком;
        принятие реплики или решения — отдельная операция.
      </p>
      {(meeting.agent_turns ?? []).map((t) => (
        <p key={t.work_id}>
          {positionName(t.assignment_id)} · Work {t.work_id} ·{" "}
          {t.automatic_round_id ? "Автораунд" : "Подтверждено владельцем"} · {t.accepted_at}
        </p>
      ))}
      {meeting.resolution && (
        <div className={styles.panel}>
          <h4>Итоговое решение</h4>
          <p>{meeting.resolution.report.text}</p>
          <p>Основания: {meeting.resolution.report.basis.join(", ")}</p>
          {meeting.resolution.report.tasks.map((t, i) => (
            <p key={i}>
              {t.title} · {positionName(t.assignment_id)} — {t.goal}
            </p>
          ))}
          <p>Запись для руководителя в журнале №{meeting.resolution.message_sequence}.</p>
          <p>
            {meeting.resolution.task_plan
              ? "Подготовлен план " +
                meeting.resolution.task_plan.plan_id +
                ". Исполнение не разрешено."
              : "Дополнительный план не создан."}
          </p>
        </div>
      )}
      {round && (
        <div className={styles.panel}>
          <h4>Автоматический раунд</h4>
          <p>
            {round.status === "running"
              ? "Выполняется"
              : round.status === "completed"
                ? "Завершён"
                : "Остановлен"}{" "}
            · {round.completed_turns}/{round.input.rounds * round.input.assignment_ids.length}{" "}
            реплик
          </p>
          <p>
            Допуск до {new Date(round.input.expires_at).toLocaleString("ru-RU")}
            {round.reason ? " · " + round.reason : ""}
          </p>
          {round.pending && <p>Последний Work: {round.pending.work_id}</p>}
          <button type="button" disabled={disabled} onClick={reload}>
            Обновить протокол и статус раунда
          </button>
          {runningRound && (
            <fieldset className={styles.form} disabled={disabled}>
              <label>
                <span>
                  <input
                    type="checkbox"
                    checked={stopConfirmed}
                    onChange={(e) => setStopConfirmed(e.target.checked)}
                  />{" "}
                  Подтверждаю отзыв допуска
                </span>
              </label>
              <button type="button" disabled={!stopConfirmed} onClick={stopRound}>
                Остановить автоматический раунд
              </button>
            </fieldset>
          )}
        </div>
      )}
      {live && !runningRound && (
        <fieldset className={styles.form} disabled={disabled}>
          <button
            type="button"
            onClick={() =>
              execute(async (signal) => {
                const result = await membershipRequest<{ items: ProjectChoice[] }>(
                  "/api/v1/projects",
                  signal
                );
                if (!signal.aborted) {
                  setProjects(result.items);
                  reset();
                }
              })
            }
          >
            Загрузить проекты
          </button>
          <label>
            Проект исполнения
            <select
              value={project}
              disabled={Boolean(pinnedProject)}
              onChange={(e) => {
                setProject(e.target.value);
                reset();
              }}
            >
              <option value="">Выберите проект</option>
              {pinnedProject && !projects.some((p) => p.id === pinnedProject) && (
                <option value={pinnedProject}>{pinnedProject}</option>
              )}
              {projects
                .filter((p) => !pinnedProject || p.id === pinnedProject)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!project}
            onClick={() => {
              reset();
              execute((signal) => loadWork(signal, project));
            }}
          >
            Обновить Work и полномочия проекта
          </button>
          {loaded && (
            <>
              <p>
                Политика проекта: {profile?.base_level} · версия {profile?.version}
              </p>
              {works.length ? (
                <>
                  <label>
                    Work текущей версии протокола
                    <select
                      value={workId}
                      onChange={(e) => {
                        setWorkId(e.target.value);
                        resetPreview();
                      }}
                    >
                      {works.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.dag_binding?.organization_meeting_turn?.resolution
                            ? "Итог менеджера"
                            : positionName(
                                w.dag_binding?.organization_meeting_turn?.assignment_id ?? ""
                              )}{" "}
                          · {w.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    Состояние: {selectedWork?.status} · Критик:{" "}
                    {selectedWork?.review?.verdict ?? "—"}
                  </p>
                  <button type="button" disabled={!checkedWork} onClick={read}>
                    Прочитать проверенный результат
                  </button>
                  {preview && (
                    <div className={styles.panel}>
                      <h4>{preview.resolution ? "Рекомендация руководителя" : "Реплика агента"}</h4>
                      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {preview.text}
                      </pre>
                      <small>SHA-256: {preview.artifact.sha256}</small>
                      {preview.resolution && (
                        <label>
                          <span>
                            <input
                              type="checkbox"
                              checked={prepare}
                              onChange={(e) => {
                                setPrepare(e.target.checked);
                                setAccept(false);
                              }}
                            />{" "}
                            Подготовить план из предложенных задач без запуска
                          </span>
                        </label>
                      )}
                      <label>
                        <span>
                          <input
                            type="checkbox"
                            checked={accept}
                            onChange={(e) => setAccept(e.target.checked)}
                          />{" "}
                          Подтверждаю принятие показанного результата
                        </span>
                      </label>
                      <button type="button" disabled={!accept} onClick={acceptReport}>
                        {preview.resolution
                          ? "Зафиксировать итог и закрыть совещание"
                          : "Добавить реплику в протокол"}
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <label>
                    Агент для реплики
                    <select
                      value={speaker}
                      onChange={(e) => {
                        setSpeaker(e.target.value);
                        setCost(false);
                      }}
                    >
                      <option value="">Выберите участника</option>
                      {speakers.map((id) => (
                        <option key={id} value={id}>
                          {positionName(id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>Осталось реплик: {remaining}</p>
                  <label>
                    <span>
                      <input
                        type="checkbox"
                        checked={cost}
                        onChange={(e) => setCost(e.target.checked)}
                      />{" "}
                      Разрешаю выбранный модельный запрос или ограниченный раунд
                    </span>
                  </label>
                  <div className={styles.bar}>
                    <button
                      type="button"
                      disabled={!cost || !speakers.includes(speaker) || remaining === 0}
                      onClick={() => start("turns")}
                    >
                      Запросить реплику
                    </button>
                    <button
                      type="button"
                      disabled={!cost || !managerAllowed || !!meeting.resolution}
                      onClick={() => start("resolution")}
                    >
                      Запросить итог руководителя
                    </button>
                  </div>
                  {!round && (
                    <div className={styles.panel}>
                      <h4>Автоматические раунды</h4>
                      <p>
                        Только A4+, 2–4 различных агента, 1–2 раунда. Максимум 8 реплик суммарно, до
                        трёх модельных запросов на реплику.
                      </p>
                      {roundSpeakers.map((id) => (
                        <label key={id}>
                          <span>
                            <input
                              type="checkbox"
                              checked={people.includes(id)}
                              disabled={!people.includes(id) && people.length >= 4}
                              onChange={(e) => {
                                setPeople((old) =>
                                  e.target.checked ? [...old, id] : old.filter((x) => x !== id)
                                );
                                setCost(false);
                              }}
                            />{" "}
                            {positionName(id)}
                          </span>
                        </label>
                      ))}
                      <p>
                        Очередь выступлений: {people.map(positionName).join(" → ") || "Не выбрана"}
                      </p>
                      <label>
                        Раунды
                        <select
                          value={rounds}
                          onChange={(e) => {
                            setRounds(Number(e.target.value));
                            setCost(false);
                          }}
                        >
                          <option value={1}>1</option>
                          <option value={2}>2</option>
                        </select>
                      </label>
                      <label>
                        Срок допуска
                        <select
                          value={minutes}
                          onChange={(e) => {
                            setMinutes(Number(e.target.value));
                            setCost(false);
                          }}
                        >
                          {[5, 15, 30, 60].map((n) => (
                            <option key={n} value={n}>
                              {n} мин.
                            </option>
                          ))}
                        </select>
                      </label>
                      {!roundAuthority && (
                        <p>Политика проекта не разрешает автономную координацию A4+.</p>
                      )}
                      <button type="button" disabled={!cost || !roundAllowed} onClick={armRound}>
                        Разрешить {people.length * rounds} реплик в автоматическом раунде
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </fieldset>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      <p className={styles.muted}>
        После изменения протокола или состава нужно заново обновить состояние. Незавершённые Work
        можно найти в исходном проекте; смена проекта не отменяет предыдущую операцию.
      </p>
    </section>
  );
}
