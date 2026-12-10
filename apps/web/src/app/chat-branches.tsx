"use client";

import { useEffect, useId, useRef, useState } from "react";
import type {
  ChatBranchList,
  CreateChatBranch,
  ForkChat,
  ForkChatResponse,
  GeneralChatMessage,
  GeneralChatMessageAcceptedResponse
} from "@cosmora/contracts";
import styles from "./chat-branches.module.css";
import { WorkspaceIcon } from "./workspace-icons";
import { conversationTree } from "./conversation-tree";

export function ChatForkButton({
  chatId,
  messageId,
  confidential,
  disabled,
  onOpen,
  onError
}: {
  chatId: string;
  messageId: string;
  confidential: boolean;
  disabled: boolean;
  onOpen: (id: string) => void;
  onError: (message: string | null) => void;
}) {
  const attempt = useRef<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  async function fork() {
    if (active.current) return;
    const scope = new AbortController();
    active.current = scope;
    setBusy(true);
    onError(null);
    const key = "cosmora:pending-chat-fork:" + chatId + ":" + messageId;
    try {
      if (!confidential) attempt.current ??= sessionStorage.getItem(key);
    } catch {
      // The current view still keeps the pending identity.
    }
    const id = (attempt.current ??= crypto.randomUUID());
    const remember = (pending: boolean) => {
      if (confidential) return;
      try {
        if (pending) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
      } catch {
        // The current view still keeps the pending identity.
      }
    };
    remember(true);
    const base = "/api/v1/chats/";
    const input: ForkChat = { kind: "fork", message_id: messageId, client_branch_id: id };
    try {
      const response = await fetch(`${base}${encodeURIComponent(chatId)}/branches/fork`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.any([scope.signal, AbortSignal.timeout(20_000)])
      }).catch(() => null);
      if (response && response.status < 500 && !response.ok && response.status !== 429) {
        attempt.current = null;
        remember(false);
        const detail = (await response.json()) as { error?: { message?: string } };
        throw new Error(detail.error?.message ?? "Не удалось создать чат.");
      }
      const accepted = response?.ok
        ? ((await response.json().catch(() => null)) as ForkChatResponse | null)
        : null;
      if (accepted?.chat.id !== id && !scope.signal.aborted) {
        const saved = await fetch(base + encodeURIComponent(id) + "/branches", {
          cache: "no-store",
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(8_000)])
        });
        const origin = saved.ok ? ((await saved.json()) as ChatBranchList).fork_origin : null;
        if (origin?.chat_id !== chatId || origin.message_id !== messageId)
          throw new Error("Не удалось подтвердить создание чата. Нажмите кнопку ещё раз.");
      }
      if (!scope.signal.aborted) {
        remember(false);
        onOpen(id);
      }
    } catch (cause) {
      if (!scope.signal.aborted)
        onError(cause instanceof Error ? cause.message : "Не удалось создать чат.");
    } finally {
      if (!scope.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <button
      type="button"
      className="message-action"
      aria-label="Начать новый чат с этого ответа"
      title="Начать новый чат с этого ответа"
      aria-busy={busy}
      disabled={disabled || busy}
      onClick={() => void fork()}
    >
      <WorkspaceIcon name="new-chat" />
    </button>
  );
}

export function ChatBranchButton({
  assistant,
  disabled,
  onClick
}: {
  assistant: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="message-action"
      aria-label={assistant ? "Повторить ответ" : "Изменить запрос"}
      title={assistant ? "Повторить ответ" : "Изменить запрос"}
      disabled={disabled}
      onClick={onClick}
    >
      <WorkspaceIcon name={assistant ? "repeat" : "edit"} />
    </button>
  );
}

function BranchDialog({
  chatId,
  message,
  onClose,
  onCreated
}: {
  chatId: string;
  message: GeneralChatMessage;
  onClose: () => void;
  onCreated: (accepted: GeneralChatMessageAcceptedResponse) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const attempt = useRef<CreateChatBranch | null>(null);
  const id = useId();
  const editing = message.role === "user";
  const [text, setText] = useState(message.content);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    dialog.current?.showModal();
    if (editing) input.current?.focus();
    return () => controller.abort();
  }, [editing]);

  const submit = async () => {
    const scope = lifetime.current;
    if (!scope || scope.signal.aborted || pending) return;
    const request =
      attempt.current ??
      (editing
        ? {
            kind: "edit" as const,
            message_id: message.id,
            client_branch_id: crypto.randomUUID(),
            content: text.trim()
          }
        : {
            kind: "regenerate" as const,
            message_id: message.id,
            client_branch_id: crypto.randomUUID()
          });
    attempt.current = request;
    setPending(true);
    setError(null);
    try {
      let response: Response;
      try {
        response = await fetch(`/api/v1/chats/${encodeURIComponent(chatId)}/branches`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(20_000)])
        });
      } catch {
        // A committed branch can already be running. Recover its known identity; never create another ID.
        const recovered = await fetch(`/api/v1/chats/${request.client_branch_id}`, {
          cache: "no-store",
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(8_000)])
        });
        if (!recovered.ok)
          throw new Error(
            "Не удалось подтвердить создание. Повтор использует тот же идентификатор и не создаст второй вариант."
          );
        const detail = (await recovered.json()) as {
          chat: GeneralChatMessageAcceptedResponse["chat"];
          messages: GeneralChatMessage[];
        };
        const user = detail.messages.findLast((item) => item.role === "user");
        if (!user?.run_id || detail.chat.id !== request.client_branch_id)
          throw new Error("Не удалось подтвердить вариант. Проверьте историю чатов.");
        if (!scope.signal.aborted)
          onCreated({
            chat: detail.chat,
            user_message: user,
            run_id: user.run_id,
            stream_url: `/api/v1/chat-runs/${user.run_id}/events`
          });
        return;
      }
      if (!response.ok) {
        if ([400, 404, 409].includes(response.status)) {
          attempt.current = null;
          setUncertain(false);
        }
        const detail = (await response.json()) as { error?: { message?: string } };
        throw new Error(detail.error?.message ?? "Не удалось создать вариант.");
      }
      const accepted = (await response.json()) as GeneralChatMessageAcceptedResponse;
      if (accepted.chat.id !== request.client_branch_id || !accepted.run_id)
        throw new Error("Не удалось подтвердить вариант.");
      if (!scope.signal.aborted) onCreated(accepted);
    } catch (cause) {
      if (!scope.signal.aborted) {
        setUncertain(attempt.current !== null);
        setError(cause instanceof Error ? cause.message : "Не удалось создать вариант.");
      }
    } finally {
      if (!scope.signal.aborted) setPending(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        if (pending) event.preventDefault();
        else onClose();
      }}
    >
      <h2 id={id}>{editing ? "Изменить запрос" : "Повторить ответ"}</h2>
      <p>
        Создадим отдельный вариант с историей до этого запроса. Исходная переписка сохранится. Новый
        ответ использует выбранную модель.
      </p>
      {editing && (
        <>
          <label htmlFor={`${id}-text`}>Новый текст запроса</label>
          <textarea
            id={`${id}-text`}
            ref={input}
            value={text}
            maxLength={100_000}
            rows={7}
            disabled={pending || uncertain}
            onChange={(event) => setText(event.target.value)}
          />
          {Boolean(message.attachments?.length) && (
            <p>Вложения этого запроса сохранятся в варианте.</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className={styles.buttons}>
        <button type="button" disabled={pending} onClick={onClose}>
          Отмена
        </button>
        <button
          type="button"
          disabled={pending || (editing && !text.trim())}
          onClick={() => void submit()}
        >
          {pending
            ? "Создаём вариант…"
            : uncertain
              ? "Повторить создание"
              : "Создать вариант и получить ответ"}
        </button>
      </div>
    </dialog>
  );
}

export function ChatBranches({
  chatId,
  message,
  disabled,
  onClose,
  onOpen,
  onCreated
}: {
  chatId: string;
  message: GeneralChatMessage | null;
  disabled: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onCreated: (accepted: GeneralChatMessageAcceptedResponse) => void;
}) {
  const [loaded, setLoaded] = useState<{ chatId: string; family: ChatBranchList } | null>(null);
  const family = loaded?.chatId === chatId ? loaded.family : null;
  const tree = family ? conversationTree(family) : [];
  const selectorId = useId();
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/v1/chats/${encodeURIComponent(chatId)}/branches`, {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)])
    })
      .then(async (response) => {
        if (!response.ok) return;
        const data = (await response.json()) as ChatBranchList;
        if (!controller.signal.aborted && data.items.some((item) => item.chat_id === chatId))
          setLoaded({ chatId, family: data });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [chatId]);
  return (
    <>
      {family?.fork_origin && (
        <a
          className={styles.selector}
          href={
            "/?" +
            new URLSearchParams({
              chat: family.fork_origin.chat_id,
              message: family.fork_origin.message_id
            }).toString()
          }
        >
          Исходный ответ
        </a>
      )}
      {family && family.items.length > 1 && (
        <div className={styles.selector}>
          <label htmlFor={selectorId}>Варианты переписки</label>
          <select
            id={selectorId}
            value={chatId}
            disabled={disabled}
            onChange={(event) => onOpen(event.target.value)}
          >
            {tree.map(({ item, depth }) => (
              <option key={item.chat_id} value={item.chat_id}>
                {"— ".repeat(Math.min(depth, 8))}
                {item.chat_id === family.root_chat_id ? "Исходный чат" : item.title}
              </option>
            ))}
          </select>
          <details>
            <summary>Дерево версий</summary>
            <ul aria-label="Дерево версий">
              {tree.map(({ item, depth }) => (
                <li key={item.chat_id} style={{ marginInlineStart: Math.min(depth, 8) * 12 }}>
                  <button
                    className={styles.action}
                    type="button"
                    disabled={disabled || item.chat_id === chatId}
                    aria-current={item.chat_id === chatId ? "true" : undefined}
                    onClick={() => onOpen(item.chat_id)}
                  >
                    {item.kind === "original"
                      ? "Исходный"
                      : item.kind === "edit"
                        ? "Правка"
                        : "Повтор"}
                    {" · "}
                    {item.title}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
      {message && (
        <BranchDialog
          key={message.id}
          chatId={chatId}
          message={message}
          onClose={onClose}
          onCreated={onCreated}
        />
      )}
    </>
  );
}
