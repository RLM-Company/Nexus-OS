"use client";
import { useEffect, useId, useRef, useState } from "react";
import { WorkspaceIcon } from "./workspace-icons";
import styles from "./create-project-dialog.module.css";

export function CreateProjectDialog({
  onClose,
  onCreated
}: {
  onClose: () => void;
  onCreated: (id: string, view: "chat" | "project") => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [join, switchMode] = useState(false);
  const [view, choose] = useState<"project" | "chat">("chat");
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ id: string; title: string } | null>(null);
  const locked = useRef(false);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  async function submit() {
    if (locked.current || !title.trim()) return;
    locked.current = true;
    setPending(true);
    setError("");
    if (join) {
      try {
        const id = title.trim();
        if (id === "." || id === ".." || id.length > 128) throw Error();
        const res = await fetch("/api/v1/projects/" + encodeURIComponent(id) + "/members/accept", {
          method: "POST",
          signal: AbortSignal.timeout(15000)
        });
        if (!res.ok) throw Error();
        onCreated(id, "project");
      } catch {
        setError(
          "Не удалось подтвердить доступ. Проверьте ID проекта и приглашение в этот аккаунт."
        );
      } finally {
        locked.current = false;
        setPending(false);
      }
      return;
    }
    const request = attempt.current ?? { id: crypto.randomUUID(), title: title.trim() };
    attempt.current = request;
    try {
      const response = await fetch("/api/v1/projects/empty", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: request.title, client_project_id: request.id }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error();
      const value = (await response.json()) as { project: { id: string } };
      onCreated(value.project.id, view);
    } catch {
      // Reconcile a lost response before retrying the same idempotent creation.
      try {
        const response = await fetch(`/api/v1/projects/${request.id}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) throw new Error();
        onCreated(request.id, view);
      } catch {
        setError("Не удалось подтвердить создание. Повторите: второй проект не появится.");
      }
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className={styles.dialog + " ps-create"}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <header>
        <span>
          <WorkspaceIcon name="projects" />
        </span>
        <h2 id={titleId}>{join ? "Принять приглашение" : "Создать проект"}</h2>
        <button
          type="button"
          aria-label="Закрыть создание проекта"
          disabled={pending}
          onClick={onClose}
        >
          <WorkspaceIcon name="close" />
        </button>
      </header>
      <p>
        {join
          ? "Введите ID проекта, владелец которого пригласил ваш аккаунт."
          : "Чат, материалы и память проекта будут собраны вместе."}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label>
          {join ? "ID проекта" : "Название проекта"}
          <input
            autoFocus
            required
            maxLength={join ? 128 : 160}
            value={title}
            disabled={pending || attempt.current !== null}
            placeholder={join ? "ID из приглашения" : "Например, Запуск продукта"}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {!join && (
          <div className="ps-start">
            <span>После создания</span>
            <div className="ps-choice">
              {(["chat", "project"] as const).map((t) => (
                <button
                  type="button"
                  key={t}
                  aria-pressed={t === view}
                  disabled={pending}
                  onClick={() => choose(t)}
                >
                  {t === "chat" ? "Открыть чат" : "Настроить проект"}
                </button>
              ))}
            </div>
          </div>
        )}
        {!attempt.current && (
          <button
            className="ps-join"
            type="button"
            disabled={pending}
            onClick={() => {
              switchMode(!join);
              setTitle("");
              setError("");
            }}
          >
            {join ? "Создать новый проект" : "У меня есть приглашение"}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={pending} onClick={onClose}>
            Отмена
          </button>
          <button type="submit" disabled={pending || !title.trim()}>
            {pending ? "Подождите…" : join ? "Принять приглашение" : "Создать проект"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
