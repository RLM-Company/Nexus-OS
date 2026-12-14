"use client";

import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ToolSurface } from "./workspace-sections";
import { WorkspaceIcon, type IconName } from "./workspace-icons";
import styles from "./quick-switcher.module.css";

type Destination = { id: string; title: string };
const destinations = [
  ["work", "Work"],
  ["code", "Koscode"],
  ["multi-agent", "Stars"],
  ["files", "Файлы"],
  ["images", "Изображения"],
  ["research", "Исследования"],
  ["presentations", "Презентации"],
  ["sites", "Сайты"],
  ["games", "Игры"],
  ["apps", "Интеграции"],
  ["features", "Возможности"],
  ["settings", "Настройки"]
] as const satisfies ReadonlyArray<readonly [ToolSurface & IconName, string]>;
type Result = { icon: IconName; key: string; label: string; group: string; run: () => void };

export function QuickSwitcher({
  hiddenTrigger = false,
  chats,
  projects,
  onNewChat,
  onOpenChat,
  onOpenProject,
  onNavigate
}: {
  hiddenTrigger?: boolean;
  chats: Destination[];
  projects: Destination[];
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onOpenProject: (id: string) => void;
  onNavigate: (surface: "manager" | ToolSurface) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        (event.key.toLowerCase() === "k" || event.code === "KeyK")
      ) {
        if (event.isComposing || event.defaultPrevented || event.shiftKey) return;
        event.preventDefault();
        if (document.querySelector("dialog[open]") && !dialog.current?.open) return;
        if (!dialog.current?.open)
          previousFocus.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    if (open) {
      if (!dialog.current?.open) dialog.current?.showModal();
      input.current?.focus();
    } else if (dialog.current?.open) {
      dialog.current.close();
      const target = previousFocus.current;
      if (target?.isConnected) target.focus();
      else trigger.current?.focus();
    }
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const choose = (run: () => void) => {
    close();
    run();
  };
  const actions: Result[] = [
    { key: "new-chat", icon: "new-chat", label: "Новый чат", group: "Действия", run: onNewChat },
    {
      key: "history-search",
      icon: "search",
      label: "Поиск по истории",
      group: "Действия",
      run: () => window.location.assign("/search")
    },
    ...destinations.map(([key, label]) => ({
      key,
      label,
      icon: key,
      group: ["research", "presentations", "images", "games", "sites", "files"].includes(key)
        ? "Studio"
        : ["work", "code", "multi-agent"].includes(key)
          ? "Режимы"
          : "Пространство",
      run: () => onNavigate(key)
    }))
  ];
  const options: Result[] = [
    ...actions,
    ...chats.map((chat) => ({
      key: `chat:${chat.id}`,
      label: chat.title,
      icon: "chats" as const,
      group: "Чаты",
      run: () => onOpenChat(chat.id)
    })),
    ...projects.map((project) => ({
      key: `project:${project.id}`,
      label: project.title,
      icon: "projects" as const,
      group: "Проекты",
      run: () => onOpenProject(project.id)
    }))
  ];
  const search = query.trim().toLocaleLowerCase("ru");
  const results = options
    .filter((option) => !search || option.label.toLocaleLowerCase("ru").includes(search))
    .slice(0, 50);
  const move = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(
      dialog.current?.querySelectorAll<HTMLButtonElement>("[data-quick-result]") ?? []
    );
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? (current + 1) % buttons.length
        : current <= 0
          ? buttons.length - 1
          : current - 1;
    buttons[next]?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        hidden={hiddenTrigger}
        style={hiddenTrigger ? { display: "none" } : undefined}
        type="button"
        className={styles.trigger}
        aria-label="Быстрый переход"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => {
          previousFocus.current = trigger.current;
          setOpen(true);
        }}
      >
        <WorkspaceIcon name="search" />
        <kbd>Ctrl K</kbd>
      </button>
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label="Быстрый переход"
        onClose={close}
        onKeyDown={move}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className={styles.content}>
          <div className={styles.search}>
            <WorkspaceIcon name="search" />
            <input
              ref={input}
              type="search"
              autoComplete="off"
              spellCheck={false}
              aria-label="Найти чат, проект или раздел"
              placeholder="Чат, проект или раздел…"
              maxLength={120}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Enter" && results.length) {
                  event.preventDefault();
                  choose(results[0]!.run);
                }
              }}
            />
            <button type="button" onClick={close} aria-label="Закрыть быстрый переход">
              Esc
            </button>
          </div>
          <div className={styles.results} key={search}>
            {results.map((result, index) => (
              <Fragment key={result.key}>
                {index > 0 && results[index - 1]?.group !== result.group && (
                  <div className={styles.divider} aria-hidden="true" />
                )}
                <button data-quick-result type="button" onClick={() => choose(result.run)}>
                  <WorkspaceIcon name={result.icon} />
                  <span>{result.label}</span>
                  {results[index - 1]?.group !== result.group && <small>{result.group}</small>}
                </button>
              </Fragment>
            ))}
            {!results.length && <p role="status">Совпадений нет. Попробуйте другое название.</p>}
          </div>
          <p className={styles.hint}>
            <kbd>↑</kbd> <kbd>↓</kbd> Выбор <kbd>Enter</kbd> Открыть <kbd>Esc</kbd> Закрыть
          </p>
        </div>
      </dialog>
    </>
  );
}
