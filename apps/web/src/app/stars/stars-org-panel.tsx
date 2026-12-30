"use client";
import { useEffect, useState, type FormEvent } from "react";
import styles from "./stars.module.css";

const roles = {
  owner: "Владелец",
  chief: "Главный агент",
  submanager: "Менеджер проекта",
  executor: "Исполнитель",
  senior: "Проверяющий"
};

type OrgNode = {
  id: string;
  role: keyof typeof roles;
  manager_id: string | null;
  responsibility_zones: string[];
  project_ids: string[];
  status: "active" | "paused" | "removed";
  effective_from: string;
};
type Org = { team_scope: string; version: number; nodes: OrgNode[]; checksum?: string };
type Edit = { editing?: true; id: string; role: OrgNode["role"]; manager: string; zones: string };

// A scoped agent view deliberately omits the owner's checksum. Malformed
// responses must never be treated as an empty team or crash the mission.
async function readRoster(response: Response, scope: string): Promise<Org> {
  const org = (await response.json()) as Org;
  const texts = (value: unknown) =>
    Array.isArray(value) && value.every((text) => typeof text === "string");
  if (
    !org ||
    org.team_scope !== scope ||
    !Number.isSafeInteger(org.version) ||
    (org.checksum !== undefined && typeof org.checksum !== "string") ||
    !Array.isArray(org.nodes) ||
    !org.nodes.every(
      (node) =>
        node &&
        typeof node.id === "string" &&
        typeof node.role === "string" &&
        Object.hasOwn(roles, node.role) &&
        (node.manager_id === null || typeof node.manager_id === "string") &&
        texts(node.responsibility_zones) &&
        texts(node.project_ids) &&
        typeof node.effective_from === "string" &&
        ["active", "paused", "removed"].includes(node.status)
    )
  )
    throw Error("INVALID_STARS_ROSTER");
  return org;
}

export function StarsOrgPanel({ scope }: { scope: string }) {
  const [org, setOrg] = useState<Org | null>(null);
  const [current, setCurrent] = useState<Edit | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = "/api/v1/stars/org/" + encodeURIComponent(scope);
  const members = org?.nodes.filter((node) => node.status !== "removed") ?? [];
  const existing = current?.editing ? members.find(({ id }) => id === current.id) : undefined;

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok && response.status !== 404) throw new Error();
        const value = response.ok ? await readRoster(response, scope) : null;
        if (!controller.signal.aborted) {
          setOrg(value);
          setReady(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Состав команды недоступен.");
      });
    return () => controller.abort();
  }, [scope, url]);

  const write = async (node: OrgNode, op: "add" | "update" | "remove") => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(org ? url + "/change" : url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          org ? { expected_version: org.version, changes: [{ op, node }] } : { nodes: [node] }
        )
      });
      if (!response.ok) {
        const { error: detail } = (await response.json()) as { error?: { code?: string } };
        if (detail?.code === "STALE_VERSION") {
          const latest = await fetch(url, { cache: "no-store" });
          if (latest.ok) setOrg(await readRoster(latest, scope));
          setError("Состав изменился в другой вкладке. Сверьте его перед повтором.");
        } else {
          setError(
            detail?.code === "UNKNOWN_MANAGER"
              ? "Переназначьте подчинённых, чтобы удалить их руководителя."
              : "Не удалось сохранить состав. Проверьте роли, зоны и связи."
          );
        }
        return;
      }
      setOrg(await readRoster(response, scope));
      setCurrent(null);
    } catch {
      setError("Не удалось подтвердить изменение состава. Откройте миссию повторно.");
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!current?.id.trim()) return;
    const role = current.role;
    void write(
      {
        id: current.id.trim(),
        role,
        manager_id: current.manager || null,
        responsibility_zones: [
          ...new Set(
            current.zones
              .split(",")
              .map((zone) => zone.trim())
              .filter(Boolean)
          )
        ],
        project_ids:
          role === "submanager" && existing?.role !== "submanager"
            ? [scope]
            : (existing?.project_ids ?? []),
        status: existing?.status ?? "active",
        effective_from: existing?.effective_from ?? new Date().toISOString()
      },
      existing ? "update" : "add"
    );
  };

  if (!scope) return null;
  return (
    <section aria-label="Состав постоянной команды" className={styles.work}>
      <h2>Состав команды</h2>
      {error && <p role="alert">{error}</p>}
      {ready && !org && <p>Состав не настроен.</p>}
      {org && (
        <>
          <p>
            Версия {org.version}
            {org.checksum
              ? " · контрольная сумма " + org.checksum.slice(0, 12)
              : " · только просмотр"}
          </p>
          <ul>
            {org.nodes.map((node) => (
              <li key={node.id}>
                <strong>{node.id}</strong> — {roles[node.role]}
                {node.manager_id ? `, руководитель: ${node.manager_id}` : ""}
                {node.responsibility_zones.length
                  ? `, зоны: ${node.responsibility_zones.join(", ")}`
                  : ""}
                {node.status === "paused"
                  ? " · на паузе"
                  : node.status === "removed"
                    ? " · удалён"
                    : ""}
                {org.checksum && node.status !== "removed" && (
                  <span>
                    {" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setCurrent({
                          editing: true,
                          id: node.id,
                          role: node.role,
                          manager: node.manager_id ?? "",
                          zones: node.responsibility_zones.join(", ")
                        })
                      }
                    >
                      Настроить {node.id}
                    </button>{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void write(
                          {
                            ...node,
                            status: node.status === "active" ? "paused" : "active"
                          },
                          "update"
                        )
                      }
                    >
                      {node.status === "active" ? "Приостановить" : "Возобновить"} {node.id}
                    </button>{" "}
                    <button
                      type="button"
                      disabled={busy || members.length < 2}
                      onClick={() => {
                        if (window.confirm(`Удалить ${node.id} из состава?`))
                          void write(node, "remove");
                      }}
                    >
                      Удалить {node.id}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {ready && (!org || org.checksum) && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            setCurrent({
              id: "",
              role: org ? "executor" : "chief",
              manager: "",
              zones: ""
            })
          }
        >
          {org ? "Добавить агента" : "Создать состав"}
        </button>
      )}
      {current && (!org || org.checksum) && (
        <form className={styles.setup} onSubmit={submit}>
          <label>
            Имя или ID агента
            <input
              required
              disabled={busy || Boolean(existing)}
              maxLength={128}
              value={current.id}
              onChange={(event) => setCurrent({ ...current, id: event.target.value })}
            />
          </label>
          <label>
            Роль
            <select
              disabled={busy}
              value={current.role}
              onChange={(event) =>
                setCurrent({ ...current, role: event.target.value as OrgNode["role"] })
              }
            >
              {(Object.keys(roles) as OrgNode["role"][]).map((role) => (
                <option key={role} value={role}>
                  {roles[role]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Руководитель
            <select
              disabled={busy}
              value={current.manager}
              onChange={(event) => setCurrent({ ...current, manager: event.target.value })}
            >
              <option value="">Без руководителя</option>
              {members
                .filter(({ id }) => id !== current.id)
                .map(({ id }) => (
                  <option key={id}>{id}</option>
                ))}
            </select>
          </label>
          <label>
            Зоны через запятую
            <input
              disabled={busy}
              value={current.zones}
              onChange={(event) => setCurrent({ ...current, zones: event.target.value })}
            />
          </label>
          <button type="submit" disabled={busy}>
            Сохранить состав
          </button>
          <button type="button" onClick={() => setCurrent(null)}>
            Закрыть настройку
          </button>
        </form>
      )}
    </section>
  );
}
