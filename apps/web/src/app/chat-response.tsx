"use client";

import { contextualFollowUps } from "./chat-followups";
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
  content: string;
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
        void navigator.clipboard.writeText(content).then(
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
  const name = language?.slice(9).replace(/[^a-z0-9]/gi, "") || "txt";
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
        <CopyButton content={content} label="Копировать код" />
        <button
          type="button"
          onClick={() => downloadText(content, `kosmora-code.${diff ? "patch" : name}`)}
        >
          <WorkspaceIcon name="download" /> Скачать код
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
            <a href={href} target="_blank" rel="noopener noreferrer">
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
        table: ({ children }) => (
          <div className="response-table">
            <table>{children}</table>
          </div>
        )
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
  if (!content) {
    if (assistant && (status === "failed" || status === "cancelled"))
      return <small className={styles.liveResponseLabel}>{liveLabel}</small>;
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
      {liveLabel && <small className={styles.liveResponseLabel}>{liveLabel}</small>}
      <ScheduleChatContext.Provider value={scheduleContext}>
        <AdaptiveProposalContext.Provider value={ready}>
          <VisualChatContext.Provider value={visualContext}>
            <ResponseMarkdown content={content} />
          </VisualChatContext.Provider>
        </AdaptiveProposalContext.Provider>
      </ScheduleChatContext.Provider>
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
      {complete && onFollowUp && (
        <div className="response-followups" aria-label="Продолжить разговор">
          {contextualFollowUps(content).map((item) => (
            <button key={item.label} type="button" onClick={() => onFollowUp(item.prompt)}>
              {item.label} <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
