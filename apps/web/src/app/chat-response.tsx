"use client";

import { memo, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Markdown, { type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { WorkspaceIcon } from "./workspace-icons";
import { LoadingDots } from "./ui/feedback";
import styles from "./chat-code.module.css";
import { CodeText } from "./ui/code-text";
import { FormaWorkbench } from "./forma/forma-workbench";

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
  useEffect(
    () => () => {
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
        if (reset.current) clearTimeout(reset.current);
        if (!navigator.clipboard) {
          setState("failed");
          return;
        }
        void navigator.clipboard.writeText(content).then(
          () => {
            setState("copied");
            reset.current = setTimeout(() => setState("idle"), 2000);
          },
          () => setState("failed")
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
  const first = node?.children[0];
  const code = first?.type === "element" ? first : undefined;
  const content = (code?.children ?? [])
    .map((item) => (item.type === "text" ? item.value : ""))
    .join("");
  const classes = code?.properties.className;
  const language = Array.isArray(classes)
    ? classes.find((item: unknown) => typeof item === "string" && item.startsWith("language-"))
    : undefined;
  const name = language?.slice(9).replace(/[^a-z0-9]/gi, "") || "txt";
  const diff = name === "diff" || name === "patch";
  const lines = content.replace(/\n$/, "").split("\n");
  const added = diff
    ? lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length
    : 0;
  const removed = diff
    ? lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length
    : 0;
  if (["forma", "formapipe"].includes(name.toLowerCase()))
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

/** Four continuation prompts adapted to the actual answer. They are not a
 * model-generated list: the real generator needs a dedicated endpoint and is
 * tracked separately. The prompts always carry the answer into the follow-up
 * so the model bases its reply on this context. */
export function contextualFollowUps(content: string): Array<{ label: string; prompt: string }> {
  const topic = content.replace(/\s+/gu, " ").trim().slice(0, 240);
  const base = `Опирайся на предыдущий ответ: ${topic}`;
  const hasNumbers = /\d/u.test(content);
  const hasSteps = /шаг|план|этап|задач/iu.test(content);
  return [
    hasNumbers
      ? {
          label: "Свести числа",
          prompt: `${base}. Сведи все числа в одну таблицу, сохрани единицы и оговорки.`
        }
      : {
          label: "В таблицу",
          prompt: `${base}. Оформи сравнение в таблицу, сохрани важные факты и отметь пробелы.`
        },
    hasSteps
      ? {
          label: "Проверить план",
          prompt: `${base}. Проверь план: зависимости, критерии готовности и риски.`
        }
      : {
          label: "Собрать план",
          prompt: `${base}. Собери рабочий план: шаги, результаты, зависимости и критерии готовности.`
        },
    { label: "Объяснить проще", prompt: `${base}. Объясни проще и приведи один пример.` },
    {
      label: "Следующие шаги",
      prompt: `${base}. Предложи конкретные следующие шаги и что нужно проверить.`
    }
  ];
}

export function ChatResponse({
  content,
  assistant,
  complete = false,
  streaming = false,
  onFollowUp,
  actions,
  activityLabel
}: {
  content: string | null;
  assistant: boolean;
  complete?: boolean;
  streaming?: boolean;
  onFollowUp?: (prompt: string) => void;
  actions?: ReactNode;
  activityLabel?: string;
}) {
  if (!content) return <LoadingDots label={activityLabel ?? "Формирую ответ"} />;
  if (!assistant)
    return (
      <div>
        <p>{content}</p>
        {complete && (
          <div className={styles.userActions}>
            <CopyButton content={content} label="Копировать запрос" iconOnly />
            {actions}
          </div>
        )}
      </div>
    );
  return (
    <div className="chat-response" data-streaming={streaming || undefined}>
      <ResponseMarkdown content={content} />
      {complete && (
        <div className="response-actions">
          <CopyButton content={content} label="Копировать ответ" iconOnly />
          {actions}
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
