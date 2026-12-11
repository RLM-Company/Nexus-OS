"use client";

import { useEffect, useRef, useState } from "react";
import type { SiteDesignBrief } from "@cosmora/contracts";
import type { ResearchRun } from "@cosmora/core";
import styles from "./sites.module.css";

type Reference = SiteDesignBrief["references"][number];
const directions = [
  {
    id: "minimal",
    label: "Минимализм",
    palette: { background: "#f5f3ed", text: "#24251f", accent: "#4b5c45" },
    typography: "sans",
    density: "spacious"
  },
  {
    id: "expressive",
    label: "Контраст",
    palette: { background: "#17171d", text: "#f7f7f4", accent: "#bded54" },
    typography: "mono",
    density: "balanced"
  },
  {
    id: "editorial",
    label: "Редакционный",
    palette: { background: "#f7eee3", text: "#35231e", accent: "#9b493c" },
    typography: "serif",
    density: "compact"
  }
] as const;
const initial: SiteDesignBrief = {
  template: "landing",
  direction: "minimal",
  palette: { ...directions[0].palette },
  typography: "sans",
  density: "spacious",
  references: []
};
const cut = (text: string, limit: number) => text.trim().slice(0, limit).toWellFormed();
function safeUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      url.href.length <= 500
    )
      return url.href;
  } catch {
    /* malformed URL */
  }
  return undefined;
}

export function SiteDesignPanel({
  projectId,
  enabled,
  disabled,
  value,
  onChange
}: {
  projectId: string;
  enabled: boolean;
  disabled: boolean;
  value: SiteDesignBrief | null;
  onChange: (value: SiteDesignBrief | null) => void;
}) {
  const design = value ?? initial;
  const [kind, setKind] = useState<"link" | "text" | "image">("link");
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [run, setRun] = useState<ResearchRun | null>(null);
  const [searching, setSearching] = useState(false);
  const pending = useRef<{ question: string; id: string } | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);
  const add = (reference: Reference) => {
    if (design.references.length >= 6) {
      setError("Максимум шесть референсов.");
      return;
    }
    if (
      design.references.some(
        (item) =>
          item.label === reference.label &&
          item.note === reference.note &&
          item.url === reference.url
      )
    ) {
      setError("Референс уже добавлен.");
      return;
    }
    onChange({ ...design, references: [...design.references, reference] });
    setError("");
  };
  const upload = async (file: File) => {
    setError("");
    setPreview("");
    if (kind === "image") {
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size > 2 * 1024 * 1024
      ) {
        setError("Нужен PNG, JPEG или WebP до 2 МБ.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (!lifecycle.current?.signal.aborted && typeof reader.result === "string") {
          setPreview(reader.result);
          setLabel(cut(file.name, 120));
        }
      };
      reader.onerror = () => setError("Не удалось прочитать изображение.");
      reader.readAsDataURL(file);
    } else {
      if (file.size > 8192 || !/\.(txt|md)$/i.test(file.name)) {
        setError("Нужен TXT или MD до 8 КиБ.");
        return;
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        if (!lifecycle.current?.signal.aborted) {
          setLabel(cut(file.name, 120));
          setNote(cut(text, 600));
        }
      } catch {
        setError("Не удалось прочитать текст UTF-8.");
      }
    }
  };
  const search = async () => {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || searching || !enabled || !query.trim()) return;
    setSearching(true);
    setError("");
    try {
      const question = cut("Примеры дизайна сайтов: " + query, 240);
      if (!pending.current) pending.current = { question, id: crypto.randomUUID() };
      const response = await fetch("/api/v1/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        body: JSON.stringify({
          project_id: projectId,
          question: pending.current.question,
          search_mode: "search",
          synthesize: false,
          client_request_id: pending.current.id
        })
      });
      if (!response.ok) {
        if ([400, 401, 403, 404, 422, 423].includes(response.status)) pending.current = null;
        throw Error("Поиск не запущен. Проверьте доступность Research и разрешения.");
      }
      const result = (await response.json()) as ResearchRun;
      if (!signal.aborted) {
        setRun(result);
        pending.current = null;
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Поиск недоступен.");
    } finally {
      if (!signal.aborted) setSearching(false);
    }
  };
  const activeRunId =
    run && ["queued", "searching", "reading", "synthesizing"].includes(run.status) ? run.id : null;
  useEffect(() => {
    if (!activeRunId) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void fetch("/api/v1/research/" + encodeURIComponent(activeRunId), {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      })
        .then(async (response) => {
          if (!response.ok) throw Error();
          const result = (await response.json()) as ResearchRun;
          if (!controller.signal.aborted && result.project_id === projectId) setRun(result);
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setError("Не удалось обновить поиск. Откройте отчёт Research.");
        });
    }, 1800);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeRunId, projectId]);

  return (
    <details className={styles.designPanel}>
      <summary>Дизайн и референсы {value ? "· настроено" : ""}</summary>
      <label>
        <span>Использовать дизайн-бриф</span>
        <input
          type="checkbox"
          checked={Boolean(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked ? initial : null)}
        />
      </label>
      {value && (
        <>
          <label>
            Шаблон
            <select
              aria-label="Шаблон"
              value={design.template}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...design, template: event.target.value as SiteDesignBrief["template"] })
              }
            >
              <option value="landing">Лендинг</option>
              <option value="portfolio">Портфолио</option>
              <option value="business">Сайт компании</option>
              <option value="editorial">Редакционный сайт</option>
            </select>
          </label>
          <div className={styles.designVariants} aria-label="Варианты оформления">
            {directions.map((variant) => (
              <button
                type="button"
                key={variant.id}
                aria-pressed={design.direction === variant.id}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...design,
                    direction: variant.id,
                    palette: { ...variant.palette },
                    typography: variant.typography,
                    density: variant.density
                  })
                }
              >
                <span
                  className={styles.designSample}
                  style={{
                    background: variant.palette.background,
                    color: variant.palette.text,
                    fontFamily:
                      variant.typography === "serif"
                        ? "Georgia,serif"
                        : variant.typography === "mono"
                          ? "monospace"
                          : "system-ui,sans-serif"
                  }}
                >
                  <strong>Aa</strong>
                  <i style={{ background: variant.palette.accent }} />
                </span>
                {variant.label}
              </button>
            ))}
          </div>
          <div className={styles.paletteFields}>
            {(
              [
                ["background", "Фон"],
                ["text", "Текст"],
                ["accent", "Акцент"]
              ] as const
            ).map(([key, title]) => (
              <label key={key}>
                {title}
                <input
                  type="color"
                  value={design.palette[key]}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange({
                      ...design,
                      palette: { ...design.palette, [key]: event.target.value }
                    })
                  }
                />
              </label>
            ))}
          </div>
          <label>
            Типографика
            <select
              aria-label="Типографика"
              value={design.typography}
              disabled={disabled}
              onChange={(event) =>
                onChange({
                  ...design,
                  typography: event.target.value as SiteDesignBrief["typography"]
                })
              }
            >
              <option value="sans">Без засечек</option>
              <option value="serif">С засечками</option>
              <option value="mono">Моноширинная</option>
            </select>
          </label>
          <label>
            Плотность
            <select
              aria-label="Плотность"
              value={design.density}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...design, density: event.target.value as SiteDesignBrief["density"] })
              }
            >
              <option value="compact">Компактная</option>
              <option value="balanced">Сбалансированная</option>
              <option value="spacious">Просторная</option>
            </select>
          </label>
          <h3>Референсы ({design.references.length}/6)</h3>
          {design.references.map((reference, index) => (
            <div className={styles.referenceRow} key={index}>
              <strong>{reference.label}</strong>
              <small>{reference.note}</small>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...design,
                    references: design.references.filter((_, i) => i !== index)
                  })
                }
              >
                Удалить
              </button>
            </div>
          ))}
          <label>
            Тип референса
            <select
              aria-label="Тип референса"
              value={kind}
              disabled={disabled}
              onChange={(event) => {
                setKind(event.target.value as typeof kind);
                setPreview("");
              }}
            >
              <option value="link">Ссылка и описание</option>
              <option value="text">Текст / файл</option>
              <option value="image">Изображение и описание</option>
            </select>
          </label>
          {kind !== "link" && (
            <label>
              Загрузить референс
              <input
                type="file"
                disabled={disabled}
                accept={kind === "image" ? "image/png,image/jpeg,image/webp" : ".txt,.md"}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void upload(file);
                }}
              />
            </label>
          )}
          {preview && (
            <div
              className={styles.referenceImage}
              role="img"
              aria-label="Локальный предпросмотр референса"
              style={{ backgroundImage: "url(" + preview + ")" }}
            />
          )}
          <label>
            Название
            <input
              maxLength={120}
              value={label}
              disabled={disabled}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          {kind === "link" && (
            <label>
              URL референса
              <input
                value={url}
                maxLength={500}
                disabled={disabled}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
          )}
          <label>
            Что взять из референса
            <textarea
              rows={3}
              value={note}
              maxLength={600}
              disabled={disabled}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <small className={styles.caption}>
            В модель передаётся только описание и выбранная ссылка. Изображение остаётся в браузере;
            ссылка не открывается автоматически.
          </small>
          <button
            type="button"
            disabled={disabled || !label.trim() || !note.trim() || design.references.length >= 6}
            onClick={() => {
              const link = kind === "link" ? safeUrl(url) : undefined;
              if (kind === "link" && !link) {
                setError("Нужна корректная HTTP(S)-ссылка.");
                return;
              }
              add({
                kind,
                label: cut(label, 120),
                note: cut(note, 600),
                ...(link ? { url: link } : {})
              });
              setLabel("");
              setNote("");
              setUrl("");
              setPreview("");
            }}
          >
            Добавить референс
          </button>
          <h3>Поиск через Research</h3>
          <label>
            Поисковый запрос
            <input
              value={query}
              maxLength={200}
              disabled={disabled || searching || Boolean(activeRunId)}
              onChange={(event) => {
                setQuery(event.target.value);
                pending.current = null;
              }}
            />
          </label>
          <button
            type="button"
            disabled={disabled || !enabled || searching || Boolean(activeRunId) || !query.trim()}
            onClick={() => void search()}
          >
            {searching
              ? "Запускаем поиск…"
              : activeRunId
                ? "Поиск выполняется…"
                : "Найти референсы"}
          </button>
          {run && (
            <div className={styles.referenceRow}>
              <a
                href={"/research-workspace?run_id=" + encodeURIComponent(run.id)}
                target="_blank"
                rel="noreferrer"
              >
                Отчёт Research
              </a>
              <small>Статус: {run.status}</small>
              {run.status === "completed" &&
                run.sources
                  .filter((source) => source.status === "read")
                  .slice(0, 6)
                  .map((source) => (
                    <div key={source.url}>
                      <strong>{source.title}</strong>
                      <button
                        type="button"
                        disabled={disabled || design.references.length >= 6 || !safeUrl(source.url)}
                        onClick={() => {
                          const link = safeUrl(source.url);
                          if (link)
                            add({
                              kind: "research",
                              label: cut(source.title || link, 120),
                              note: cut(
                                source.passages[0] ||
                                  source.snippet ||
                                  "Выбранный текстовый источник",
                                600
                              ),
                              url: link
                            });
                        }}
                      >
                        Добавить источник
                      </button>
                    </div>
                  ))}
            </div>
          )}
          <small className={styles.caption}>
            Поиск текстовых веб-источников без синтеза модели. Не поиск изображений в Pinterest.
          </small>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </details>
  );
}
