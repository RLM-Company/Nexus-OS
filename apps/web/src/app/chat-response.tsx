"use client";

import { visibleFollowUps } from "./chat-followups";
import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from "react";
import Markdown, { type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { WorkspaceIcon } from "./workspace-icons";
import { LoadingDots } from "./ui/feedback";
import { codeExtension, sheetText } from "./chat-result";
import styles from "./chat-code.module.css";
import { CodeText } from "./ui/code-text";
import { FormaWorkbench } from "./forma/forma-workbench";
import { VisualResponse } from "./visual-response";
import { VisualChatContext } from "./visual-response-state";
import { AdaptiveProposal, AdaptiveProposalContext } from "./adaptive-ui/proposal";
import { ChatScheduleProposal, ScheduleChatContext } from "./chat-schedule-proposal";
import { liveResponseLabel, type LiveResponseStatus } from "./chat-live-state";

export function downloadText(content: string, name: string, mimeType = "text/plain;charset=utf-8") {
  downloadBlob(new Blob([content], { type: mimeType }), name);
}
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
function CopyButton({
  content,
  label,
  iconOnly = false
}: {
  content: string | (() => string);
  label: string;
  iconOnly?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current++;
      if (reset.current) clearTimeout(reset.current);
    },
    []
  );
  return (
    <button
      type="button"
      className={iconOnly ? "message-action" : undefined}
      aria-label={label}
      title={
        state === "copied" ? "Скопировано" : state === "failed" ? "Копирование недоступно" : label
      }
      onClick={() => {
        const current = ++attempt.current;
        if (reset.current) clearTimeout(reset.current);
        if (!navigator.clipboard) {
          setState("failed");
          return;
        }
        void navigator.clipboard
          .writeText(typeof content === "function" ? content() : content)
          .then(
            () => {
              if (current !== attempt.current) return;
              setState("copied");
              reset.current = setTimeout(() => setState("idle"), 2000);
            },
            () => {
              if (current === attempt.current) setState("failed");
            }
          );
      }}
    >
      <WorkspaceIcon name={state === "copied" ? "check" : "copy"} />
      <span aria-live="polite" className={iconOnly ? styles.srOnly : undefined}>
        {state === "copied" ? "Скопировано" : state === "failed" ? "Копирование недоступно" : label}
      </span>
    </button>
  );
}
function CodeBlock({ children, node }: ComponentProps<"pre"> & ExtraProps) {
  const { ready } = useContext(ScheduleChatContext);
  const first = node?.children[0];
  const code = first?.type === "element" ? first : undefined;
  const content = (code?.children ?? [])
    .map((item) => (item.type === "text" ? item.value : ""))
    .join("");
  const classes = code?.properties.className;
  const language = Array.isArray(classes)
    ? classes.find((item: unknown) => typeof item === "string" && item.startsWith("language-"))
    : undefined;
  if (language === "language-kosmora-view")
    return <VisualResponse raw={content} offset={node?.position?.start.offset} />;
  const name =
    language
      ?.slice(9)
      .replace(/[^a-z0-9+#]/gi, "")
      .slice(0, 24) || "txt";
  const diff = name === "diff" || name === "patch";
  const lines = content.replace(/\n$/, "").split("\n");
  const added = diff
    ? lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length
    : 0;
  const removed = diff
    ? lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length
    : 0;
  if (language === "language-kosmora-ui") return <AdaptiveProposal raw={content} />;
  if (language === "language-kosmora-schedule") return <ChatScheduleProposal raw={content} />;
  if (["forma", "formapipe"].includes(name.toLowerCase()) && ready)
    return <FormaWorkbench initialSource={content} />;
  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <span className={styles.language}>
          <WorkspaceIcon name="code" />
          {name}
        </span>
        {diff && (
          <span className={styles.counts} aria-label={`${added} добавлено, ${removed} удалено`}>
            +{added} / −{removed}
          </span>
        )}
        <CopyButton content={content} label="Копировать код" iconOnly />
        <button
          type="button"
          disabled={!ready}
          aria-label="Скачать код"
          title={ready ? "Скачать код" : "Скачивание после завершения ответа"}
          onClick={() => downloadText(content, `kosmora-code.${codeExtension(name)}`)}
        >
          <WorkspaceIcon name="download" />
        </button>
      </div>
      <pre className={styles.body}>
        {content && lines.length <= 2000 ? (
          <code>
            {lines.map((line, index) => (
              <span
                className={`${styles.line} ${diff && line.startsWith("+") && !line.startsWith("+++") ? styles.added : diff && line.startsWith("-") && !line.startsWith("---") ? styles.removed : ""}`}
                key={index}
              >
                <span className={styles.number} aria-hidden="true">
                  {index + 1}
                </span>
                <span className={styles.text}>
                  {diff ? line || "\u00a0" : <CodeText text={line || "\u00a0"} language={name} />}
                </span>
              </span>
            ))}
          </code>
        ) : (
          children
        )}
      </pre>
    </div>
  );
}
function ResultTable({ children }: { children?: ReactNode }) {
  const { ready } = useContext(ScheduleChatContext);
  const table = useRef<HTMLTableElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const rows = () =>
    Array.from(table.current!.rows, (r) => Array.from(r.cells, (c) => c.innerText));
  function tools() {
    return (
      ready && (
        <>
          <CopyButton
            iconOnly
            label="Копировать таблицу"
            content={() => sheetText(rows(), false)}
          />
          <button
            type="button"
            title="Скачать CSV"
            aria-label="Скачать CSV"
            onClick={() =>
              downloadText(
                "\uFEFF" + sheetText(rows(), true),
                "Kosmora.csv",
                "text/csv;charset=utf-8"
              )
            }
          >
            <WorkspaceIcon name="download" />
          </button>
        </>
      )
    );
  }
  const [expanded, expand] = useState(false);
  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <span className={styles.language}>
          <WorkspaceIcon name="canvas" />
          Таблица
        </span>
        {tools()}
        <button
          type="button"
          title="Развернуть таблицу"
          aria-label="Развернуть таблицу"
          onClick={() => {
            expand(true);
            dialog.current?.showModal();
          }}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M4 10V4h6m4 0h6v6m0 4v6h-6M4 14v6h6" />
          </svg>
        </button>
      </div>
      <div className="response-table" tabIndex={0} role="region" aria-label="Данные таблицы">
        <table ref={table}>{children}</table>
      </div>
      <dialog
        ref={dialog}
        className={styles.sheet}
        aria-label="Таблица"
        onClose={() => expand(false)}
      >
        <div className={styles.toolbar}>
          <span className={styles.language}>Таблица</span>
          {tools()}
          <button
            type="button"
            title="Закрыть"
            aria-label="Закрыть таблицу"
            onClick={() => dialog.current?.close()}
          >
            <WorkspaceIcon name="close" />
          </button>
        </div>
        {expanded && (
          <div className="response-table" tabIndex={0} role="region" aria-label="Все данные">
            <table>{children}</table>
          </div>
        )}
      </dialog>
    </div>
  );
}

function SourceList() {
  const base = useRef<HTMLDivElement>(null);
  const [links, setLinks] = useState<{ url: string; title: string }[]>([]);
  useEffect(() => {
    const urls = new Map<string, string>();
    for (const a of base.current?.parentElement?.querySelectorAll<HTMLAnchorElement>(
      "a[data-citation]"
    ) ?? []) {
      try {
        const url = new URL(a.href);
        if (!["http:", "https:"].includes(url.protocol)) continue;
        if (!urls.has(url.href)) urls.set(url.href, a.innerText.trim() || url.hostname);
      } catch {
        continue;
      }
    }
    setLinks(Array.from(urls, ([url, title]) => ({ url, title })));
  }, []);
  return (
    <div ref={base}>
      {links.length > 0 && (
        <details className={styles.sources}>
          <summary>Источники · {links.length}</summary>
          <small>Ссылки из ответа с веб-поиском</small>
          {links.map(({ url, title }) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer">
              {title}
              <small>{new URL(url).hostname}</small>
            </a>
          ))}
        </details>
      )}
    </div>
  );
}
export function AnswerTools({ children }: { children: ReactNode }) {
  const target = useRef<HTMLDetailsElement>(null);
  return (
    <details
      className={styles.tools}
      ref={target}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !target.current?.querySelector("dialog[open]") &&
          target.current
        ) {
          target.current.open = false;
          target.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary role="button" aria-label="Действия с ответом" title="Действия с ответом">
        <WorkspaceIcon name="more" />
      </summary>
      <div>{children}</div>
    </details>
  );
}
const ResponseMarkdown = memo(function ResponseMarkdown({ content }: { content: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      urlTransform={(url) =>
        /^https?:\/\//i.test(url) ||
        /^\/api\/v1\/media\/assets\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:\?download=1)?$/i.test(
          url
        )
          ? url
          : ""
      }
      components={{
        pre: CodeBlock,
        a: ({ children, href }) =>
          href ? (
            <a data-citation="" href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        img: ({ alt, src }) =>
          typeof src === "string" &&
          /^\/api\/v1\/media\/assets\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(src) ? (
            <span className="chat-generated-image">
              <img src={src} alt={alt || "Сгенерированное изображение"} loading="lazy" />
              <a
                href={`${src}?download=1`}
                download
                aria-label="Скачать изображение"
                title="Скачать изображение"
              >
                <WorkspaceIcon name="download" />
              </a>
              <a
                href={`/?surface=images&reference=${src.split("/").at(-1)}`}
                aria-label="Редактировать изображение"
                title="Редактировать изображение"
              >
                <WorkspaceIcon name="edit" />
              </a>
            </span>
          ) : (
            <span>{alt ? `[Изображение: ${alt}]` : "[Изображение]"}</span>
          ),
        table: ResultTable
      }}
    >
      {content}
    </Markdown>
  );
});

function MessageTime({ value }: { value?: string | undefined }) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  const date = new Date(value);
  return (
    <time
      className={styles.messageTime}
      dateTime={value}
      title={date.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" })}
    >
      {date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
    </time>
  );
}

export { contextualFollowUps } from "./chat-followups";

export function ChatResponse({
  content,
  assistant,
  complete = false,
  streaming = false,
  responseStatus,
  onFollowUp,
  createdAt,
  scheduleChatId,
  messageId,
  searched = false,
  actions
}: {
  content: string | null;
  assistant: boolean;
  complete?: boolean;
  streaming?: boolean;
  responseStatus?: LiveResponseStatus;
  onFollowUp?: (prompt: string) => void;
  createdAt?: string;
  scheduleChatId?: string | undefined;
  messageId?: string;
  searched?: boolean;
  actions?: ReactNode;
}) {
  const status = responseStatus ?? (complete ? "completed" : streaming ? "streaming" : "pending");
  const liveLabel = assistant ? liveResponseLabel(status, Boolean(content)) : null;
  const ready = complete && !streaming;
  // Stable context values keep completed Markdown widgets from re-rendering
  // solely because a parent chat snapshot was refreshed.
  const scheduleContext = useMemo(
    () => ({ ready, chatId: scheduleChatId }),
    [ready, scheduleChatId]
  );
  const visualContext = useMemo(
    () => ({
      messageId: ready ? messageId : undefined,
      onFollowUp: ready ? onFollowUp : undefined
    }),
    [ready, messageId, onFollowUp]
  );
  const suggestions = ready && assistant && onFollowUp && content ? visibleFollowUps(content) : [];
  if (!content) {
    if (assistant && (status === "failed" || status === "cancelled"))
      return (
        <small role="status" className={styles.liveResponseLabel}>
          {streaming ? "Формирую ответ" : liveLabel}
        </small>
      );
    if (assistant && status === "completed") return <p>Ответ завершён без текста.</p>;
    return <LoadingDots label="Формирую ответ" />;
  }
  if (!assistant)
    return (
      <div className="user-message-content">
        <p>{content}</p>
        {complete && (
          <div className={styles.userActions}>
            <CopyButton content={content} label="Копировать запрос" iconOnly />
            {actions}
            <MessageTime value={createdAt} />
          </div>
        )}
      </div>
    );
  return (
    <div className="chat-response" data-streaming={streaming || undefined}>
      {liveLabel && (
        <small role="status" className={styles.liveResponseLabel}>
          {streaming ? "Формирую ответ" : liveLabel}
        </small>
      )}
      <ScheduleChatContext.Provider value={scheduleContext}>
        <AdaptiveProposalContext.Provider value={ready}>
          <VisualChatContext.Provider value={visualContext}>
            <ResponseMarkdown content={content} />
          </VisualChatContext.Provider>
        </AdaptiveProposalContext.Provider>
      </ScheduleChatContext.Provider>
      {ready && searched && <SourceList key={content} />}
      {complete && (
        <div className="response-actions">
          <CopyButton content={content} label="Копировать ответ" iconOnly />
          {actions}
          <MessageTime value={createdAt} />
        </div>
      )}
      {!complete && !streaming && <MessageTime value={createdAt} />}
      {!complete && (status === "failed" || status === "cancelled") && (
        <div className="response-actions">
          <CopyButton content={content} label="Копировать незавершённый ответ" />
        </div>
      )}
      {complete && onFollowUp && suggestions.length > 0 && (
        <div className="response-followups" aria-label="Продолжить разговор">
          {suggestions.map((item) => (
            <button key={item.label} type="button" onClick={() => onFollowUp(item.prompt)}>
              {item.label} <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
