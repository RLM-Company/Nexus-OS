"use client";

import { useEffect, useRef, useState } from "react";
import { inspectSiteSource, type SiteSourceFinding } from "./site-source-diagnostics";
import styles from "./sites.module.css";
import { readVisualElements, type VisualElement, type VisualPatch } from "./site-visual-edit";

const tags = new Set(
  "a abbr article aside b blockquote br button caption code col colgroup dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input label legend li main mark nav ol option p picture pre section select small source span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul".split(
    " "
  )
);
const attributes = new Set(
  "alt class colspan dir height id lang placeholder role rowspan style title type value width".split(
    " "
  )
);
const policy =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'";

/** Template contents are inert. Serialize only static HTML, then isolate it again in a sandbox. */
export function staticSiteDocument(content: string, selectable = false): string {
  if (new TextEncoder().encode(content).length > 512 * 1024)
    throw Error("Размер предпросмотра превышает 512 КиБ.");
  const template = document.createElement("template");
  template.innerHTML = content;
  const editable = selectable ? readVisualElements(content) : new Map<string, VisualElement>();
  for (const [index, element] of [...template.content.querySelectorAll("*")].entries()) {
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(element.localName)) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const image =
        name === "src" &&
        element.localName === "img" &&
        /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(attribute.value);
      if (!image && !attributes.has(name) && !/^aria-[a-z-]+$/.test(name))
        element.removeAttribute(attribute.name);
    }
    if (editable.has(String(index))) element.setAttribute("data-kosmora-visual-id", String(index));
    if (["button", "input", "select", "textarea"].includes(element.localName))
      element.setAttribute("disabled", "");
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1">${selectable ? '<style>[data-kosmora-highlighted="true"]{outline:2px solid #5084d5!important;outline-offset:2px!important}</style>' : ""}</head><body>${template.innerHTML}</body></html>`;
}

export function SitePreview({
  content,
  visual
}: {
  content: string;
  visual?: {
    disabled: boolean;
    onEdit: (element: VisualElement, patch: VisualPatch) => void;
    onMove: (element: VisualElement, direction: -1 | 1) => void;
  };
}) {
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<{
    source: string;
    id: string;
    element: VisualElement;
  } | null>(null);
  const [fields, setFields] = useState({
    text: "",
    color: "#222222",
    background: "#ffffff",
    padding: "0",
    size: "16"
  });
  const [changed, setChanged] = useState<string[]>([]);
  const frame = useRef<HTMLIFrameElement>(null);
  const selectionMode = Boolean(visual && selecting && !visual.disabled);
  const current = selection?.source === content && selectionMode ? selection : null;
  const choose = (id: string) => {
    const element = readVisualElements(content).get(id);
    if (!element) return;
    setSelection({ source: content, id, element });
    setFields({
      text: element.text,
      color: /^#[0-9a-f]{6}$/i.test(element.color) ? element.color : "#222222",
      background: /^#[0-9a-f]{6}$/i.test(element.background) ? element.background : "#ffffff",
      padding: /^\d+px$/.test(element.padding) ? element.padding.slice(0, -2) : "0",
      size: /^\d+px$/.test(element.size) ? element.size.slice(0, -2) : "16"
    });
    setChanged([]);
  };
  const bindFrame = () => {
    if (!selectionMode) return;
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    // In selection mode only, the parent can inspect the sanitized static DOM.
    // No allow-scripts, no navigation targets, and the same deny-all CSP apply.
    doc.addEventListener("click", (event) => {
      event.preventDefault();
      const target = event.target as Element | null;
      const id = target
        ?.closest?.("[data-kosmora-visual-id]")
        ?.getAttribute("data-kosmora-visual-id");
      if (id !== null && id !== undefined) choose(id);
    });
  };
  useEffect(() => {
    if (!selectionMode) return;
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    doc.querySelectorAll("[data-kosmora-visual-id]").forEach((node) => {
      node.setAttribute(
        "data-kosmora-highlighted",
        String(node.getAttribute("data-kosmora-visual-id") === current?.id)
      );
    });
  }, [selectionMode, current?.id, content]);

  const [viewport, setViewport] = useState("desktop");
  const [preview, setPreview] = useState<{
    source: string;
    document: string;
    selectable: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [audit, setAudit] = useState<{ source: string; findings: SiteSourceFinding[] } | null>(
    null
  );
  const [auditError, setAuditError] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        setPreview({
          source: content,
          document: staticSiteDocument(content, selectionMode),
          selectable: selectionMode
        });
        setError("");
      } catch (cause) {
        setPreview(null);
        setError(cause instanceof Error ? cause.message : "Не удалось подготовить просмотр.");
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [content, selectionMode]);
  return (
    <section className={styles.preview} aria-label="Предпросмотр сайта">
      <div className={styles.toolbar} role="group" aria-label="Ширина предпросмотра сайта">
        {[
          ["desktop", "Компьютер"],
          ["tablet", "Планшет"],
          ["mobile", "Телефон"]
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={viewport === value}
            onClick={() => setViewport(value!)}
          >
            {label}
          </button>
        ))}
      </div>
      {visual && (
        <button
          type="button"
          disabled={visual.disabled}
          aria-pressed={selectionMode}
          onClick={() => setSelecting((old) => !old)}
        >
          {selectionMode ? "Завершить выбор" : "Выбрать элемент на сайте"}
        </button>
      )}
      {selectionMode && (
        <section className={styles.visualInspector} aria-label="Визуальные свойства элемента">
          <p>
            Нажмите на элемент в предпросмотре. Изменения применяются к исходнику, только если
            фрагмент найден однозначно.
          </p>
          {current ? (
            <>
              <strong>Выбран: {current.element.tag}</strong>
              {current.element.textOnly && (
                <label>
                  Текст элемента
                  <textarea
                    value={fields.text}
                    maxLength={2000}
                    onChange={(event) => {
                      setFields((old) => ({ ...old, text: event.target.value }));
                      setChanged((old) => [...new Set([...old, "text"])]);
                    }}
                  />
                </label>
              )}
              <div className={styles.visualFields}>
                {(
                  [
                    ["color", "Цвет текста"],
                    ["background", "Фон"]
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="color"
                      value={fields[key]}
                      onChange={(event) => {
                        setFields((old) => ({ ...old, [key]: event.target.value }));
                        setChanged((old) => [...new Set([...old, key])]);
                      }}
                    />
                  </label>
                ))}
                {(
                  [
                    ["padding", "Отступ, px"],
                    ["size", "Шрифт, px"]
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      min={key === "size" ? 8 : 0}
                      max={160}
                      value={fields[key]}
                      onChange={(event) => {
                        setFields((old) => ({ ...old, [key]: event.target.value }));
                        setChanged((old) => [...new Set([...old, key])]);
                      }}
                    />
                  </label>
                ))}
              </div>
              <div className={styles.row}>
                <button
                  type="button"
                  disabled={!changed.length}
                  onClick={() => {
                    const patch: VisualPatch = {};
                    for (const key of ["text", "color", "background", "padding", "size"] as const)
                      if (changed.includes(key))
                        patch[key] =
                          key === "padding" || key === "size" ? fields[key] + "px" : fields[key];
                    visual?.onEdit(current.element, patch);
                  }}
                >
                  Применить свойства
                </button>
                <button type="button" onClick={() => visual?.onMove(current.element, -1)}>
                  Выше
                </button>
                <button type="button" onClick={() => visual?.onMove(current.element, 1)}>
                  Ниже
                </button>
              </div>
            </>
          ) : (
            <p role="status">Элемент не выбран.</p>
          )}
        </section>
      )}
      <p className={styles.caption}>
        Статический просмотр: скрипты, формы и внешние ресурсы отключены.
      </p>
      <section className={styles.auditPanel} aria-label="Диагностика сайта">
        <button
          type="button"
          onClick={() => {
            try {
              setAudit({ source: content, findings: inspectSiteSource(content) });
              setAuditError("");
            } catch (cause) {
              setAudit(null);
              setAuditError(
                cause instanceof Error ? cause.message : "Проверка исходника не удалась."
              );
            }
          }}
        >
          Проверить HTML
        </button>
        {auditError && <p role="alert">{auditError}</p>}
        {audit?.source !== content && audit && (
          <p role="status">Исходник изменился. Повторите проверку HTML.</p>
        )}
        {audit?.source === content && (
          <>
            <p role="status">
              {audit.findings.length
                ? "Найдено ограничений или замечаний: " + audit.findings.length + "."
                : "Явных ограничений статического предпросмотра не обнаружено."}
            </p>
            {!!audit.findings.length && (
              <ul>
                {audit.findings.map((finding) => (
                  <li key={finding.code}>{finding.message}</li>
                ))}
              </ul>
            )}
            <p>Это локальная проверка исходника, не аудит безопасности опубликованного сайта.</p>
          </>
        )}
      </section>
      {error ? (
        <p role="alert">{error}</p>
      ) : preview?.source === content && preview.selectable === selectionMode ? (
        <div className={styles.frameArea}>
          <iframe
            className={`${styles.frame} ${styles[viewport]}`}
            title="Статический предпросмотр сайта"
            key={selectionMode ? "select" : "static"}
            ref={frame}
            onLoad={bindFrame}
            sandbox={selectionMode ? "allow-same-origin" : ""}
            referrerPolicy="no-referrer"
            srcDoc={preview.document}
          />
        </div>
      ) : (
        <div className={styles.frameArea} aria-busy="true">
          <div className={`${styles.frame} ${styles[viewport]}`}>
            <p role="status">Обновляю предпросмотр…</p>
          </div>
        </div>
      )}
    </section>
  );
}
