"use client";

import { QuotaRing } from "./quota-ring";
import Link from "next/link";
import { useOrbitDetails } from "./ui/orbit-motion";
import { useId, useRef, useState } from "react";
import { WorkspaceIcon as Icon } from "./workspace-icons";
import styles from "./workspace-navigation.module.css";
import {
  TOOL_ITEMS,
  STUDIO_ITEMS,
  type ToolSurface,
  type WorkspaceProject
} from "./workspace-sections";

const WORKSPACE_MODES = [
  { id: "manager", label: "Kosmora", icon: "chats", description: "Диалоги и идеи" },

  { id: "work", label: "Work", icon: "work", description: "Задачи и файлы" },
  { id: "code", label: "Koscode", icon: "code", description: "Код и репозитории" }
] as const;

type Surface = "manager" | ToolSurface;

export function WorkspaceModeMenu({
  surface,
  onNavigate
}: {
  surface: Surface;
  onNavigate: (surface: Surface) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const id = useId();
  const mode = ["manager", "work", "code", "multi-agent"].includes(surface) ? surface : null;
  const closeOrbitMenu = useOrbitDetails(ref);
  return (
    <details className="workspace-mode-menu" ref={ref}>
      <summary className="brand" aria-label="Режимы Kosmora" aria-controls={id}>
        <span className="brand-mark">
          <Icon name="cosmora" />
        </span>
        <span className="brand-name">
          {surface === "code" ? "Koscode" : surface === "work" ? "Work" : "Kosmora"}
        </span>
        <svg className="brand-chevron" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="m6 9 6 6 6-6"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      <nav className={`workspace-modes ${styles.panel}`} id={id} aria-label="Режимы работы">
        {WORKSPACE_MODES.map((item) => (
          <button
            type="button"
            key={item.id}
            className={styles.row}
            aria-label={item.label}
            aria-current={mode === item.id ? "page" : undefined}
            onClick={() => {
              onNavigate(item.id);
              if (ref.current) {
                closeOrbitMenu();
                ref.current.querySelector("summary")?.focus();
              }
            }}
          >
            <Icon name={item.icon} />
            <span>
              <strong>{item.label}</strong>
              <small>{item.description}</small>
            </span>
            {mode === item.id && <Icon name="check" />}
          </button>
        ))}
      </nav>
    </details>
  );
}

export function AccountMenu({
  controlCenterHref,
  busy,
  onSettings
}: {
  controlCenterHref?: string;
  busy?: boolean;
  onSettings: (tab: string) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const id = useId();
  const closeOrbitMenu = useOrbitDetails(ref);
  const close = () => {
    closeOrbitMenu();
  };
  return (
    <div className="rail-profile">
      <details className="account-area" ref={ref}>
        <summary
          className="profile account-trigger"
          aria-label="Аккаунт владельца"

          aria-controls={id}
        >
          <span className="avatar">
            <Icon name="owner" />
          </span>
          <span>
            <strong>Владелец</strong>
            <small>Локальный профиль</small>
          </span>
        </summary>
        <div className="account-menu" id={id} aria-label="Меню аккаунта">
          <div className="account-menu-heading">
            <strong>Ваше пространство</strong>
            <small>Kosmora · локальный профиль</small>
          </div>
          {(
            [
              ["Профиль", "owner", "profile-settings"],
              ["Тарифы", "plans", "plans"],
              ["Лимиты", "bolt", "account-usage"],
              ["Настройки", "settings", "general"],
              ["Кастомизация", "edit", "custom"],
              ["Питомец", "multi-agent", "pet"],
              ["Справка", "features", "help"]
            ] as const
          ).map(([label, icon, to]) =>
            to.startsWith("/") ? (
              <Link key={to} href={to} onClick={close}>
                <Icon name={icon} />
                {label}
              </Link>
            ) : (
              <button
                key={to}
                type="button"
                onClick={() => {
                  close();
                  onSettings(to);
                }}
              >
                <Icon name={icon} />
                {label}
              </button>
            )
          )}
          <Link href="/model-status" onClick={close}>
            <Icon name="bolt" />
            Модель и API
          </Link>
          {controlCenterHref && (
            <Link href={controlCenterHref} onClick={close}>
              <Icon name="settings" />
              Автономность и безопасность
            </Link>
          )}
        </div>
      </details>
      <QuotaRing busy={busy ?? false} />
    </div>
  );
}

type MobileProps = {
  surface: "manager" | ToolSurface;
  onNewChat: () => void;
  onNavigate: (surface: Surface) => void;
  chats: { id: string; title: string }[];
  projects: WorkspaceProject[];
  onOpenChat: (id: string) => void;
  onOpenProject: (id: string) => void;
};
export function MobileNavigation({
  surface,
  onNewChat,
  onNavigate,
  chats,
  projects,
  onOpenChat,
  onOpenProject
}: MobileProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const menuId = useId();
  const titleId = useId();
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase("ru");
  const matchingChats = search
    ? chats.filter((chat) => chat.title.toLocaleLowerCase("ru").includes(search))
    : chats.slice(0, 6);
  const matchingProjects = search
    ? projects.filter((project) => project.title.toLocaleLowerCase("ru").includes(search))
    : projects.slice(0, 6);
  const close = () => dialog.current?.close();
  const navigate = (id: Surface) => {
    close();
    onNavigate(id);
  };
  const studioActive = STUDIO_ITEMS.some((item) => item.id === surface);
  return (
    <>
      <nav className="mobile-nav" aria-label="Мобильная навигация">
        <button
          type="button"
          className={surface === "manager" ? "active" : ""}
          aria-current={surface === "manager" ? "page" : undefined}
          onClick={onNewChat}
        >
          <Icon name="new-chat" />
          <span>Новый чат</span>
        </button>
        <button
          type="button"
          aria-label="Stars"
          className={surface === "multi-agent" ? "active" : ""}
          aria-current={surface === "multi-agent" ? "page" : undefined}
          onClick={() => navigate("multi-agent")}
        >
          <Icon name="multi-agent" />
          <span>Stars</span>
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-controls={menuId}
          className={studioActive ? "active" : ""}
          aria-current={studioActive ? "page" : undefined}
          onClick={() => {
            dialog.current?.showModal();
            dialog.current?.querySelector<HTMLButtonElement>(".drawer-studio button")?.focus();
          }}
        >
          <Icon name="skills" />
          <span>Навыки</span>
        </button>
        <button
          type="button"
          aria-label="Все разделы"
          aria-current={surface === "code" || surface === "work" ? "page" : undefined}
          aria-haspopup="dialog"
          aria-controls={menuId}
          onClick={() => dialog.current?.showModal()}
        >
          <Icon name="more" />
          <span>Ещё</span>
        </button>
      </nav>
      <dialog
        className="workspace-drawer"
        id={menuId}
        ref={dialog}
        aria-labelledby={titleId}
        onClose={() => setQuery("")}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className="drawer-content">
          <header>
            <div>
              <small>Kosmora</small>
              <h2 id={titleId}>Ваше пространство</h2>
            </div>
            <button type="button" aria-label="Закрыть меню" onClick={close}>
              <Icon name="close" />
            </button>
          </header>
          <label className="drawer-search">
            <Icon name="search" />
            <input
              type="search"
              autoComplete="off"
              aria-label="Поиск чатов и проектов"
              placeholder="Найти чат или проект…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </label>
          {!search && (
            <>
              <section className={`drawer-modes ${styles.mobileModes}`} aria-label="Режимы работы">
                <h3>Режимы</h3>
                {WORKSPACE_MODES.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={styles.row}
                    aria-label={item.label}
                    aria-current={surface === item.id ? "page" : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    <Icon name={item.icon} />
                    <span>
                      <strong>{item.label}</strong>
                      <small>{item.description}</small>
                    </span>
                    {surface === item.id && <Icon name="check" />}
                  </button>
                ))}
              </section>
              <section>
                <h3>Навыки</h3>
                <div className="drawer-studio">
                  {STUDIO_ITEMS.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      aria-current={surface === item.id ? "page" : undefined}
                      onClick={() => navigate(item.id)}
                    >
                      <Icon name={item.id} />
                      {item.label}
                    </button>
                  ))}
                </div>
              </section>
              <div className="drawer-links">
                {TOOL_ITEMS.filter(
                  (item) => !["code", ...STUDIO_ITEMS.map((i) => i.id)].includes(item.id)
                ).map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => navigate(item.id)}
                    aria-current={surface === item.id ? "page" : undefined}
                  >
                    <Icon name={item.id} />
                    <span>
                      <strong>{item.label}</strong>
                      <small>{item.description}</small>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          {(projects.length > 0 || search) && (
            <section>
              <h3>Проекты</h3>
              {matchingProjects.length ? (
                matchingProjects.map((project) => (
                  <button
                    type="button"
                    className="drawer-history"
                    key={project.id}
                    onClick={() => {
                      close();
                      onOpenProject(project.id);
                    }}
                  >
                    <Icon name="projects" />
                    {project.title}
                  </button>
                ))
              ) : (
                <p>Проекты не найдены.</p>
              )}
            </section>
          )}
          <section>
            <h3>{search ? "Чаты" : "Последние чаты"}</h3>
            {matchingChats.length ? (
              matchingChats.map((chat) => (
                <button
                  type="button"
                  className="drawer-history"
                  key={chat.id}
                  onClick={() => {
                    close();
                    onOpenChat(chat.id);
                  }}
                >
                  <Icon name="chats" />
                  {chat.title}
                </button>
              ))
            ) : (
              <p>{search ? "Чаты не найдены." : "Здесь появится история ваших диалогов."}</p>
            )}
          </section>
        </div>
      </dialog>
    </>
  );
}
