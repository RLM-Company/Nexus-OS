"use client";

import { useEffect, useRef, useState } from "react";
import type {
  OrganizationMessage,
  OrganizationMessageInput,
  OrganizationResourceUsage,
  OrganizationTaskPlanInput,
  OrganizationTaskPlanView,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import type { AssignmentView } from "./organization-editor";
import { MemberRequestError, membershipRequest } from "./organization-members";
import { newId } from "./organization-layout";
import styles from "./organization.module.css";

type View = StarsOrganization & { assignments: AssignmentView[] };
type Position = { id: string; x: number; y: number; radius: number; color: string };
export function starPositions(input: StarsOrganizationInput): Position[] {
  const assignments = input.assignments;
  const roots = assignments.filter((a) => !a.manager_assignment_id);
  const primary = roots.find((a) => a.role === "chief") ?? roots[0] ?? assignments[0];
  const rest = assignments.filter((a) => a.id !== primary?.id);
  const positions: Position[] = primary
    ? [{ id: primary.id, x: 440, y: 280, radius: 34, color: "#b1bcf4" }]
    : [];
  // Stable radial packing: bounded rings, no randomness or recursive layout.
  for (let i = 0; i < rest.length; i++) {
    const ring = Math.floor(i / 12);
    const count = Math.min(12, rest.length - ring * 12);
    const angle = -Math.PI / 2 + (2 * Math.PI * (i % 12)) / count;
    const radius = 145 + ring * 105;
    positions.push({
      id: rest[i]!.id,
      x: 440 + Math.cos(angle) * radius * 1.4,
      y: 280 + Math.sin(angle) * radius,
      radius: rest[i]!.role === "manager" ? 22 : 15,
      color: ["#92bde7", "#c5b0de", "#a9c7bc", "#d0bd9e"][
        Math.max(
          0,
          input.departments.findIndex((d) => d.id === rest[i]!.department_id)
        ) % 4
      ]!
    });
  }
  return positions;
}
export function OrganizationStarMap({
  organization,
  draft,
  change,
  disabled,
  onAccessLost
}: {
  organization: View;
  draft: StarsOrganizationInput;
  change: (next: StarsOrganizationInput) => void;
  disabled: boolean;
  onAccessLost: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [layer, setLayer] = useState<"role" | "autonomy" | "status">("role");
  const [motion, setMotion] = useState(true);
  const [stars, setStars] = useState(true);
  const [action, setAction] = useState<"message" | "task" | "profile">("profile");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [usage, setUsage] = useState<OrganizationResourceUsage | null>(null);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const life = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const drag = useRef<{
    x: number;
    y: number;
    ox: number;
    oy: number;
    sx: number;
    sy: number;
  } | null>(null);
  useEffect(() => {
    const c = new AbortController();
    life.current = c;
    return () => c.abort();
  }, []);
  const assignment = draft.assignments.find((a) => a.id === selected);
  const participant = draft.participants.find((p) => p.id === assignment?.participant_id);
  const view = organization.assignments.find((a) => a.assignment_id === selected);
  const nodes = starPositions(draft);
  const base = "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope);
  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || lock.current || disabled) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof MemberRequestError && [401, 403, 404, 410, 423].includes(error.status))
          onAccessLost();
        else
          setNotice(
            "Запрос не подтверждён сервером. Проверьте версию и повторите без изменения данных."
          );
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const submit = () => {
    if (
      !assignment ||
      !view?.available_for_future_execution ||
      !text.trim() ||
      (action === "task" && !title.trim()) ||
      action === "profile"
    )
      return;
    const key = JSON.stringify([organization.version, selected, action, title.trim(), text.trim()]);
    if (!pending.current || pending.current.key !== key) pending.current = { key, id: newId() };
    const id = pending.current.id;
    void run(async (signal) => {
      if (action === "message") {
        const input: OrganizationMessageInput = {
          client_request_id: id,
          expected_version: organization.version,
          target: { kind: "direct", assignment_id: selected },
          text: text.trim()
        };
        const result = await membershipRequest<OrganizationMessage>(
          base + "/messages",
          signal,
          "POST",
          input
        );
        if (!signal.aborted)
          setNotice(
            "Сообщение записано в журнал №" +
              result.sequence +
              ". Это не подтверждение прочтения агентом."
          );
      } else {
        const input: OrganizationTaskPlanInput = {
          client_request_id: id,
          expected_version: organization.version,
          title: title.trim(),
          nodes: [
            {
              id: "task",
              title: title.trim(),
              goal: text.trim(),
              assignment_id: selected,
              depends_on: [],
              requires_critic: true
            }
          ]
        };
        const result = await membershipRequest<OrganizationTaskPlanView>(
          base + "/task-plans",
          signal,
          "POST",
          input
        );
        if (!signal.aborted) setNotice("План сохранён: " + result.id + ". Исполнение не запущено.");
      }
      if (!signal.aborted) {
        pending.current = null;
        setTitle("");
        setText("");
      }
    });
  };
  return (
    <section className={styles.panel} aria-label="Карта STARS">
      <div className={styles.bar}>
        <h2>STARS · Карта организации</h2>
        <span className={styles.muted}>
          {draft.participants.length} участников · {draft.assignments.length} позиций
        </span>
      </div>
      <div className={styles.starLayout}>
        <div className={styles.starMap}>
          <div className={styles.starTools}>
            <select
              aria-label="Слой карты"
              value={layer}
              onChange={(e) => setLayer(e.target.value as typeof layer)}
            >
              <option value="role">Роли</option>
              <option value="autonomy">Автономность</option>
              <option value="status">Статусы</option>
            </select>
            <button
              type="button"
              aria-label="Уменьшить карту"
              onClick={() => setZoom((z) => Math.max(0.15, z / 1.2))}
            >
              −
            </button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              aria-label="Увеличить карту"
              onClick={() => setZoom((z) => Math.min(3, z * 1.2))}
            >
              +
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setOffset({ x: 0, y: 0 });
              }}
            >
              Центр
            </button>
          </div>
          <svg
            viewBox="0 0 880 560"
            aria-label="Звёздная карта должностей"
            onPointerDown={(e) => {
              if ((e.target as Element).closest("[data-star-node]")) return;
              const matrix = e.currentTarget.getScreenCTM();
              if (!matrix) return;
              drag.current = {
                x: e.clientX,
                y: e.clientY,
                ox: offset.x,
                oy: offset.y,
                sx: matrix.a,
                sy: matrix.d
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d)
                setOffset({
                  x: d.ox + (e.clientX - d.x) / d.sx,
                  y: d.oy + (e.clientY - d.y) / d.sy
                });
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            <defs>
              <pattern id="stars-bg" width="103" height="89" patternUnits="userSpaceOnUse">
                <circle cx="7" cy="21" r="0.8" fill="#c9d4f1" opacity=".55" />
                <circle cx="74" cy="63" r="1.1" fill="#c9d4f1" opacity=".45" />
              </pattern>
              {nodes.map((n) => (
                <radialGradient key={n.id} id={"planet-" + n.id} cx="30%" cy="25%" r="80%">
                  <stop stopColor="#eef4ff" />
                  <stop offset=".27" stopColor={n.color} />
                  <stop offset="1" stopColor="#111829" />
                </radialGradient>
              ))}
            </defs>
            {stars && <rect width="880" height="560" fill="url(#stars-bg)" />}
            <g
              transform={`translate(${offset.x} ${offset.y}) translate(440 280) scale(${zoom}) translate(-440 -280)`}
            >
              {[90, 145, 250, 355].map((r) => (
                <ellipse
                  key={r}
                  cx="440"
                  cy="280"
                  rx={r * 1.4}
                  ry={r}
                  fill="none"
                  stroke="#667393"
                  strokeOpacity=".22"
                  strokeDasharray="3 7"
                />
              ))}
              {draft.assignments.map((a) => {
                const from = nodes.find((n) => n.id === a.manager_assignment_id),
                  to = nodes.find((n) => n.id === a.id);
                return from && to ? (
                  <path
                    key={a.id}
                    d={`M${from.x} ${from.y} Q${(from.x + to.x) / 2 + 18} ${(from.y + to.y) / 2 - 20} ${to.x} ${to.y}`}
                    fill="none"
                    stroke="#92a2ca"
                    strokeOpacity=".65"
                    className={motion ? styles.starSignal : ""}
                  />
                ) : null;
              })}
              {nodes.map((n) => {
                const a = draft.assignments.find((a) => a.id === n.id)!;
                const p = draft.participants.find((p) => p.id === a.participant_id);
                const v = organization.assignments.find((v) => v.assignment_id === a.id);
                const label = p?.name ?? a.title;
                const detail =
                  layer === "autonomy"
                    ? (v?.effective_autonomy_ceiling ?? a.autonomy)
                    : layer === "status"
                      ? a.status === "retired"
                        ? "Завершён"
                        : a.status === "paused"
                          ? "Пауза"
                          : v?.available_for_future_execution
                            ? "Доступен"
                            : "Недоступен"
                      : a.title;
                return (
                  <g
                    key={n.id}
                    data-star-node="true"
                    tabIndex={0}
                    role="button"
                    aria-label={"Агент " + label + " · " + a.title}
                    aria-pressed={selected === n.id}
                    className={styles.starNode}
                    onClick={() => {
                      setSelected(n.id);
                      setAction("profile");
                      setText("");
                      setTitle("");
                      setNotice("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelected(n.id);
                        setAction("profile");
                        setNotice("");
                      }
                    }}
                  >
                    <circle
                      cx={n.x}
                      cy={n.y}
                      r={n.radius + 10}
                      fill="none"
                      stroke={selected === n.id ? "#e0e7ff" : n.color}
                      strokeOpacity={selected === n.id ? 1 : 0.3}
                      strokeDasharray="3 4"
                    />
                    <ellipse
                      cx={n.x}
                      cy={n.y}
                      rx={n.radius * 1.8}
                      ry={n.radius * 0.7}
                      fill="none"
                      stroke={n.color}
                      strokeOpacity=".55"
                      transform={`rotate(-20 ${n.x} ${n.y})`}
                    />
                    <circle
                      cx={n.x}
                      cy={n.y}
                      r={n.radius}
                      fill={"url(#planet-" + n.id + ")"}
                      stroke={n.color}
                    />
                    <text
                      x={n.x}
                      y={n.y + n.radius + 18}
                      textAnchor="middle"
                      fill="#fff"
                      fontSize="13"
                      fontWeight="600"
                      stroke="#080b13"
                      strokeWidth="4"
                      paintOrder="stroke"
                    >
                      {label.slice(0, 28)}
                    </text>
                    <text
                      x={n.x}
                      y={n.y + n.radius + 32}
                      textAnchor="middle"
                      fill="#c6d0e5"
                      fontSize="10"
                      stroke="#080b13"
                      strokeWidth="3"
                      paintOrder="stroke"
                    >
                      {detail.slice(0, 32)}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>
          <div className={styles.starFooter}>
            <label>
              <input
                type="checkbox"
                checked={motion}
                onChange={(e) => setMotion(e.target.checked)}
              />{" "}
              Анимация
            </label>
            <label>
              <input type="checkbox" checked={stars} onChange={(e) => setStars(e.target.checked)} />{" "}
              Звёзды
            </label>
          </div>
        </div>
        <aside className={styles.starInspector}>
          <h2>Инспектор</h2>
          <label>
            Должность
            <select
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setAction("profile");
                setText("");
                setTitle("");
              }}
            >
              <option value="">Выберите планету</option>
              {draft.assignments.map((a) => (
                <option key={a.id} value={a.id}>
                  {draft.participants.find((p) => p.id === a.participant_id)?.name ?? a.title} ·{" "}
                  {a.title}
                </option>
              ))}
            </select>
          </label>
          {assignment && participant && (
            <>
              <h3>{participant.name}</h3>
              <p>
                {assignment.title} · {view?.effective_autonomy_ceiling ?? assignment.autonomy}
              </p>
              <p>
                {view?.available_for_future_execution ? "Позиция доступна" : "Позиция недоступна"} ·{" "}
                {participant.kind === "agent" ? "Агент" : "Человек"}
              </p>
              <div className={styles.bar}>
                <button type="button" disabled={busy} onClick={() => setAction("message")}>
                  Сообщение
                </button>
                <button type="button" disabled={busy} onClick={() => setAction("task")}>
                  Поручение
                </button>
                <button type="button" onClick={() => setAction("profile")}>
                  Профиль
                </button>
              </div>
              {action === "profile" ? (
                <>
                  <label>
                    Имя участника
                    <input
                      value={participant.name}
                      maxLength={120}
                      disabled={busy}
                      onChange={(e) =>
                        change({
                          ...draft,
                          participants: draft.participants.map((p) =>
                            p.id === participant.id ? { ...p, name: e.target.value } : p
                          )
                        })
                      }
                    />
                  </label>
                  <label>
                    Лимит запросов агента (пусто — без лимита)
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      value={participant.resource_limits?.max_model_requests ?? ""}
                      disabled={busy}
                      onChange={(e) => {
                        const limits = { ...participant.resource_limits };
                        if (e.target.value === "") delete limits.max_model_requests;
                        else
                          limits.max_model_requests = Math.max(
                            0,
                            Math.min(1000000, Math.floor(Number(e.target.value)))
                          );
                        change({
                          ...draft,
                          participants: draft.participants.map((p) =>
                            p.id === participant.id ? { ...p, resource_limits: limits } : p
                          )
                        });
                      }}
                    />
                  </label>
                  <small>Изменения профиля применяются кнопкой «Сохранить структуру».</small>
                </>
              ) : (
                <>
                  {action === "task" && (
                    <label>
                      Название
                      <input
                        value={title}
                        maxLength={160}
                        disabled={busy}
                        onChange={(e) => setTitle(e.target.value)}
                      />
                    </label>
                  )}
                  <label>
                    {action === "task" ? "Цель поручения" : "Текст сообщения"}
                    <textarea
                      maxLength={4000}
                      value={text}
                      disabled={busy}
                      onChange={(e) => setText(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={
                      disabled ||
                      busy ||
                      !view?.available_for_future_execution ||
                      !text.trim() ||
                      (action === "task" && !title.trim())
                    }
                    onClick={submit}
                  >
                    {action === "task" ? "Создать план" : "Записать сообщение"}
                  </button>
                  <small>
                    {action === "task"
                      ? "Создание плана не запускает модель."
                      : "Сообщение попадает в журнал, не запускает диалог с моделью."}
                  </small>
                </>
              )}
            </>
          )}
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() =>
              void run(async (signal) => {
                const result = await membershipRequest<OrganizationResourceUsage>(
                  base + "/resources",
                  signal
                );
                if (!signal.aborted) {
                  if (result.organization_version !== organization.version)
                    throw Error("STALE_VERSION");
                  setUsage(result);
                }
              })
            }
          >
            Обновить ресурсы
          </button>
          {usage && (
            <p>
              Запросы: {usage.usage.model_requests} / {usage.limits?.max_model_requests ?? "∞"}
              <br />
              Резерв токенов:{" "}
              {usage.usage.reserved_input_tokens + usage.usage.reserved_output_tokens}
              <br />
              Активные Work: {usage.usage.running_work}
            </p>
          )}
          {notice && (
            <p role="status" className={styles.notice}>
              {notice}
            </p>
          )}
        </aside>
      </div>
      {disabled && (
        <p className={styles.muted}>
          Сохраните изменения структуры перед отправкой новых запросов.
        </p>
      )}
    </section>
  );
}
