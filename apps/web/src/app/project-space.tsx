"use client";
import { useState, useEffect, useRef, type ReactNode } from "react";
import type { ProjectMembersView, ProjectMemberView } from "@cosmora/contracts";
import { WorkspaceIcon as Icon } from "./workspace-icons";
import { ProjectContextPanel } from "./project-context-panel";
import { ContextMemorySettings } from "./context-memory-settings";
import { PersonalSkillSettings } from "./chat-skill-settings";
import { ProjectTitleEditor } from "./project-title-editor";

type Project = { id: string; title: string; updated_at: string };
export function FolderMark() {
  return (
    <svg className="ps-folder" viewBox="0 0 88 76" fill="none" aria-hidden="true">
      <path
        d="M9 22Q9 14 17 14H34L43 22H71Q78 22 78 29V59Q78 66 71 66H16Q9 66 9 59Z"
        fill="currentColor"
      />
      <rect x="16" y="23" width="53" height="37" rx="5" fill="#fff" transform="rotate(-7 16 23)" />
      <path
        d="M14 66Q8 66 8 60L5 36Q4 29 11 29H77Q84 29 83 36L80 60Q80 66 73 66Z"
        fill="currentColor"
      />
      <path
        d="M14 66Q8 66 8 60L5 36Q4 29 11 29H77Q84 29 83 36L80 60Q80 66 73 66Z"
        fill="white"
        opacity=".23"
      />
      <path d="M44 36Q45 46 55 47Q45 48 44 58Q43 48 33 47Q43 46 44 36" fill="white" />
      <path d="M72 2Q73 10 81 11Q73 12 72 20Q71 12 63 11Q71 10 72 2" fill="currentColor" />
    </svg>
  );
}
const rows = [
  ["materials", "Файлы и инструкции", "files", "Добавьте документы и требования к ответам"],
  ["memory", "Память", "archive", "Управляйте источниками и сохранёнными сведениями"],
  ["skills", "Навыки", "skills", "Выберите инструкции для новых задач Work"],
  ["members", "Участники", "owner", "Пригласите коллег и настройте их роли"]
] as const;
type View = "overview" | (typeof rows)[number][0];
const roles = { owner: "Владелец", editor: "Редактор", viewer: "Читатель" };
function Members({ id, manage }: { id: string; manage: boolean }) {
  const url = "/api/v1/projects/" + encodeURIComponent(id) + "/members";
  const [items, list] = useState<ProjectMemberView[] | null>(null),
    [busy, lock] = useState(true),
    [error, fail] = useState(""),
    [note, notice] = useState(""),
    [account, write] = useState(""),
    [role, assign] = useState<"viewer" | "editor">("viewer"),
    [action, choose] = useState<{ person: ProjectMemberView; remove: boolean } | null>(null),
    [reason, explain] = useState("");
  const [version, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    lock(true);
    fail("");
    void fetch(url, {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const result = (await r.json()) as ProjectMembersView;
        if (result.project_id !== id || !Array.isArray(result.members)) throw Error();
        if (!controller.signal.aborted) list(result.members);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          list(null);
          fail("Список недоступен. Проверьте доступ к проекту.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) lock(false);
      });
    return () => controller.abort();
  }, [id, url, version]);
  const update = async () => {
    if (busy) return;
    lock(true);
    fail("");
    notice("");
    const member = action?.person;
    const dest = member
      ? "/" + encodeURIComponent(member.account_id) + (action?.remove ? "" : "/role")
      : "/invite";
    try {
      const res = await fetch(url + dest, {
        signal: AbortSignal.timeout(15000),
        ...(action?.remove
          ? { method: "DELETE" }
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(
                member
                  ? {
                      role: member.role === "editor" ? "viewer" : "editor",
                      expected_token: member.accepted_at,
                      reason: reason.trim()
                    }
                  : { account_id: account.trim(), role }
              )
            })
      });
      if (!res.ok) {
        fail(
          res.status === 409
            ? "Данные изменились. Обновите список и проверьте роль."
            : "Изменение отклонено. Проверьте ID и права владельца."
        );
        return;
      }
      notice(
        member
          ? action?.remove
            ? "Доступ отозван."
            : "Роль изменена."
          : "Приглашение создано. Передайте участнику ID проекта."
      );
      choose(null);
      explain("");
      write("");
      assign("viewer");
      reload((x) => x + 1);
    } catch {
      fail("Результат не подтверждён. Перед повтором обновите список.");
    } finally {
      lock(false);
    }
  };
  const duplicate = items?.some((i) => i.account_id === account.trim());
  return (
    <div className="ps-team">
      <div className="ps-title">
        <h3>Участники</h3>
        <button
          className="ps-btn"
          disabled={busy}
          onClick={() => {
            choose(null);
            notice("");
            reload((v) => v + 1);
          }}
        >
          <Icon name="repeat" />
          Обновить
        </button>
      </div>
      <p>Пригласить участника и изменить права может владелец проекта.</p>
      <div className="ps-id">
        ID проекта <code>{id}</code>
        <button
          type="button"
          aria-label="Скопировать ID проекта"
          onClick={() =>
            void (async () => {
              try {
                await navigator.clipboard.writeText(id);
                notice("ID скопирован.");
              } catch {
                fail("Выделите ID проекта и скопируйте его вручную.");
              }
            })()
          }
        >
          <Icon name="copy" />
        </button>
      </div>
      {manage && items && !action && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (account.trim() && !duplicate) void update();
          }}
        >
          <input
            required
            maxLength={128}
            aria-label="ID аккаунта"
            placeholder="ID аккаунта"
            disabled={busy}
            value={account}
            onChange={(e) => write(e.target.value)}
          />
          <div className="ps-choice">
            {(["viewer", "editor"] as const).map((v) => (
              <button
                key={v}
                disabled={busy}
                type="button"
                aria-pressed={v === role}
                onClick={() => assign(v)}
              >
                {roles[v]}
              </button>
            ))}
          </div>
          <button className="ps-btn primary" disabled={busy || !account.trim() || duplicate}>
            Пригласить
          </button>
        </form>
      )}
      {duplicate && !action && <p>Аккаунт уже в списке.</p>}
      {error && <p role="alert">{error}</p>}
      {note && <p role="status">{note}</p>}
      {busy && <p role="status">Обновляем…</p>}
      {action && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void update();
          }}
        >
          <strong>
            {action.remove
              ? "Отозвать доступ"
              : action.person.role === "viewer"
                ? "Назначить редактором"
                : "Назначить читателем"}{" "}
            · {action.person.account_id}
          </strong>
          {!action.remove && (
            <input
              placeholder="Причина смены роли"
              aria-label="Причина смены роли"
              maxLength={500}
              required
              value={reason}
              onChange={(e) => explain(e.target.value)}
            />
          )}
          <button className="ps-btn" type="button" disabled={busy} onClick={() => choose(null)}>
            Отмена
          </button>
          <button className="ps-btn primary" disabled={busy || (!action.remove && !reason.trim())}>
            Подтвердить
          </button>
        </form>
      )}
      {items?.length === 0 && <p>Других участников пока нет.</p>}
      {items?.map((m) => (
        <div key={m.account_id} className="ps-member">
          <span className="ps-icon">
            <Icon name="owner" />
          </span>
          <div>
            <strong>{m.account_id}</strong>
            <small>
              {roles[m.role]} · {m.status === "active" ? "В проекте" : "Ждём принятия"}
            </small>
          </div>
          {manage && m.role !== "owner" && !action && (
            <>
              {m.status === "active" && m.accepted_at && (
                <button
                  className="ps-btn"
                  disabled={busy}
                  onClick={() => {
                    explain("");
                    choose({ person: m, remove: false });
                  }}
                >
                  Сменить роль
                </button>
              )}
              <button
                className="ps-btn"
                disabled={busy}
                onClick={() => choose({ person: m, remove: true })}
              >
                {m.status === "active" ? "Отозвать доступ" : "Отменить приглашение"}
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
export function ProjectSpace({
  project,
  count,
  manage,
  onSaved,
  children,
  attention
}: {
  project: Project;
  count: number;
  manage: boolean;
  onSaved: (p: Project) => void;
  children?: ReactNode;
  attention?: ReactNode;
}) {
  const [tab, select] = useState<View>("overview"),
    [visited, visit] = useState<View[]>(["overview"]),
    [rename, edit] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  function go(next: View) {
    select(next);
    visit((old) => (old.includes(next) ? old : [...old, next]));
    if (root.current) root.current.scrollTop = 0;
  }
  return (
    <div className="project-context view-panel ps" role="tabpanel" aria-label="Проект" ref={root}>
      <div className="ps-body">
        <header className="ps-title">
          <FolderMark />
          <div>
            <h2>{project.title}</h2>
            <small>
              Обновлён{" "}
              {new Date(project.updated_at).toLocaleDateString("ru", {
                day: "numeric",
                month: "long",
                year: "numeric"
              })}{" "}
              · Сообщений {count}
            </small>
          </div>
          {manage && (
            <>
              {" "}
              <button
                className="ps-btn"
                aria-label="Переименовать проект"
                aria-expanded={rename}
                onClick={() => edit(!rename)}
              >
                <Icon name="edit" />
              </button>
              <button
                className="ps-btn primary"
                onClick={() => {
                  go("members");
                  requestAnimationFrame(() =>
                    root.current?.querySelector<HTMLInputElement>(".ps-team input")?.focus()
                  );
                }}
              >
                <Icon name="plus" />
                Пригласить
              </button>
            </>
          )}
        </header>
        {rename && (
          <ProjectTitleEditor
            project={project}
            onSaved={(p) => {
              onSaved(p);
              edit(false);
            }}
          />
        )}
        <div className="ps-tabs" aria-label="Управление проектом">
          {([["overview", "Обзор"], ...rows] as const).map(([v, name]) => (
            <button key={v} aria-pressed={tab === v} onClick={() => go(v)}>
              {name}
            </button>
          ))}
        </div>
        {attention}
        <section hidden={tab !== "overview"}>
          {rows.map(([v, name, icon, desc]) => (
            <button className="ps-row" key={v} onClick={() => go(v)}>
              <span className="ps-icon">
                <Icon name={icon} />
              </span>
              <span>
                <strong>{name}</strong>
                <small>{v === "members" && !manage ? "Список участников и роли" : desc}</small>
              </span>
              <Icon name="arrow" />
            </button>
          ))}
          {children}
        </section>
        {visited.includes("materials") && (
          <div hidden={tab !== "materials"} className="ps-material">
            <ProjectContextPanel
              projectId={project.id}
              projectTitle={project.title}
              messageCount={count}
            />
          </div>
        )}
        {visited.includes("memory") && (
          <div hidden={tab !== "memory"}>
            <ContextMemorySettings target={{ kind: "project", id: project.id }} />
          </div>
        )}
        {visited.includes("skills") && (
          <div hidden={tab !== "skills"}>
            <PersonalSkillSettings
              path={"/api/v1/projects/" + encodeURIComponent(project.id) + "/work-skills"}
              disabled={false}
              label="Навыки проекта"
              description="Выберите до трёх инструкций для новых задач Work. Текущие задачи сохранят исходные настройки."
              emptyMessage="Создайте личный навык, чтобы добавить его в проект."
            />
          </div>
        )}
        {visited.includes("members") && (
          <div hidden={tab !== "members"}>
            <Members id={project.id} manage={manage} />
          </div>
        )}
      </div>
    </div>
  );
}
