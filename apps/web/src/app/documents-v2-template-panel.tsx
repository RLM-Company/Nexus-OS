"use client";
import { useEffect, useRef, useState } from "react";
import type {
  DocumentsV2,
  DocumentTemplateInput,
  StoredDocumentTemplate,
  DocumentLayoutSample
} from "@cosmora/contracts";
import {
  createDocumentDraft,
  documentRequest,
  documentsBase,
  jsonRequest,
  parseTemplateSections,
  templateInput,
  uploadTemplateReference,
  type Reference,
  type TemplateCatalog
} from "./documents-v2-template-client";
import styles from "./documents-v2-template-panel.module.css";
import { DocumentEvidencePanel } from "./documents-v2-evidence-panel";
import { DocumentsV2GenerationWorkspace } from "./documents-v2-generation-panel";

type Layout = DocumentTemplateInput["page_layout"];
const dimensions: { key: keyof Layout; label: string }[] = [
  { key: "width_mm", label: "Ширина" },
  { key: "height_mm", label: "Высота" },
  { key: "margin_top_mm", label: "Сверху" },
  { key: "margin_bottom_mm", label: "Снизу" },
  { key: "margin_left_mm", label: "Слева" },
  { key: "margin_right_mm", label: "Справа" }
];

export function DocumentsV2TemplatePanel({ projectId }: { projectId: string }) {
  const [catalog, setCatalog] = useState<TemplateCatalog | null>(null);
  const [selection, setSelection] = useState<{
    id: string;
    revision: number;
    custom: boolean;
  } | null>(null);
  const [draft, setDraft] = useState<DocumentTemplateInput | null>(null);
  const [sectionText, setSectionText] = useState("");
  const [references, setReferences] = useState<Reference[]>([]);
  const [title, setTitle] = useState("");
  const [locked, setLocked] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [sample, setSample] = useState<{
    source_id: string;
    original_sha256: string;
    sample: DocumentLayoutSample;
  } | null>(null);
  const [analysisStatus, setAnalysisStatus] = useState("");
  const [created, setCreated] = useState<DocumentsV2 | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const base = documentsBase(projectId);

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : "Ошибка Documents");
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        setProgress(null);
      }
      pending.current = null;
    }
  };

  const choose = (
    item: TemplateCatalog["built_in"][number] | StoredDocumentTemplate,
    custom: boolean
  ) => {
    const input = templateInput(item);
    setSelection({ id: item.id, revision: item.revision, custom });
    setDraft(input);
    setSectionText(input.sections.map((section) => section.heading).join("\n"));
    setReferences(
      input.references.map((reference) => ({ ...reference, name: reference.source_id }))
    );
    setDirty(false);
    setSample(null);
    setAnalysisStatus("");
    setCreated(null);
  };
  const change = (next: DocumentTemplateInput) => {
    setDraft(next);
    setDirty(true);
    setCreated(null);
  };
  const analyze = (reference: Reference) =>
    run(async (signal) => {
      setSample(null);
      setAnalysisStatus("");
      const url = base + "/sources/" + encodeURIComponent(reference.source_id);
      const read = () =>
        documentRequest<{
          result: {
            source_id: string;
            original_sha256: string;
            sample: DocumentLayoutSample;
          } | null;
        }>(url + "/layout", { signal });
      let result = (await read()).result;
      if (!result) {
        const job = await documentRequest<{ status?: string }>(
          url + "/extract",
          jsonRequest("POST", {}, signal)
        );
        result = (await read()).result;
        if (!result) {
          setAnalysisStatus(
            job.status === "done"
              ? "В этой версии обработки параметры не сохранены. Загрузите новый референс после обновления обработчика."
              : "Обработка поставлена в очередь. Нажмите «Проверить оформление» повторно после завершения."
          );
          return;
        }
      }
      signal.throwIfAborted();
      if (result.original_sha256 !== reference.sha256 || result.source_id !== reference.source_id)
        throw Error("Референс изменился.");
      setSample(result);
    });
  const applySample = () => {
    if (
      !draft ||
      !sample ||
      !references.some(
        (ref) => ref.source_id === sample.source_id && ref.sha256 === sample.original_sha256
      )
    )
      return;
    const page_layout = { ...draft.page_layout, ...sample.sample.page_layout };
    if (
      page_layout.margin_left_mm + page_layout.margin_right_mm >= page_layout.width_mm ||
      page_layout.margin_top_mm + page_layout.margin_bottom_mm >= page_layout.height_mm
    ) {
      setError("Поля текущего шаблона не помещаются на найденной странице. Измените поля вручную.");
      return;
    }
    change({
      ...draft,
      page_layout,
      default_style: { ...draft.default_style, ...sample.sample.default_style }
    });
    setSample(null);
  };
  const save = (newCopy: boolean) =>
    run(async (signal) => {
      if (!draft || !selection) return;
      const input: DocumentTemplateInput = {
        ...draft,
        sections: parseTemplateSections(sectionText),
        references: references.map(({ source_id, sha256 }) => ({ source_id, sha256 }))
      };
      const revise = selection.custom && !newCopy;
      const stored = await documentRequest<StoredDocumentTemplate>(
        base + "/templates" + (revise ? "/" + encodeURIComponent(selection.id) : ""),
        jsonRequest(
          revise ? "PUT" : "POST",
          revise ? { expected_revision: selection.revision, template: input } : input,
          signal
        )
      );
      signal.throwIfAborted();
      choose(stored, true);
      setCatalog((old) =>
        old
          ? { ...old, custom: [stored, ...old.custom.filter((item) => item.id !== stored.id)] }
          : old
      );
    });

  return (
    <section className={styles.panel} aria-label="Documents 2.0 — шаблоны">
      <header className={styles.header}>
        <div>
          <small>Kosmora Studio · Documents 2.0</small>
          <h3>Создание документа</h3>
        </div>
        {!catalog && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                const loaded = await documentRequest<TemplateCatalog>(base + "/templates", {
                  signal
                });
                signal.throwIfAborted();
                setCatalog(loaded);
              })
            }
          >
            Открыть шаблоны
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {busy && (
        <p role="status">
          {progress === null
            ? "Обработка запроса…"
            : "Загрузка референса: " + Math.round(progress * 100) + "%"}
        </p>
      )}
      {catalog && (
        <div className={styles.grid}>
          <div className={styles.catalog}>
            <h4>Встроенные</h4>
            {catalog.built_in.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={selection?.id === item.id}
                onClick={() => choose(item, false)}
              >
                <strong>{item.name}</strong>
                <small>{item.description}</small>
              </button>
            ))}
            <h4>Мои шаблоны</h4>
            {catalog.custom.length === 0 && <small>Пока нет собственных шаблонов.</small>}
            {catalog.custom.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={selection?.id === item.id}
                onClick={() => choose(item, true)}
              >
                <strong>{item.name}</strong>
                <small>Версия {item.revision}</small>
              </button>
            ))}
          </div>
          {draft && selection && (
            <div className={styles.editor}>
              <fieldset disabled={busy}>
                <legend>Оформление</legend>
                <label>
                  Название шаблона
                  <input
                    value={draft.name}
                    maxLength={160}
                    onChange={(e) => change({ ...draft, name: e.target.value })}
                  />
                </label>
                <label>
                  Шрифт
                  <input
                    value={draft.default_style.font_family}
                    maxLength={128}
                    onChange={(e) =>
                      change({
                        ...draft,
                        default_style: { ...draft.default_style, font_family: e.target.value }
                      })
                    }
                  />
                </label>
                <div className={styles.fields}>
                  <label>
                    Размер, пт
                    <input
                      type="number"
                      min={4}
                      max={144}
                      value={draft.default_style.font_pt}
                      onChange={(e) =>
                        change({
                          ...draft,
                          default_style: { ...draft.default_style, font_pt: Number(e.target.value) }
                        })
                      }
                    />
                  </label>
                  <label>
                    Интервал
                    <input
                      type="number"
                      min={0.5}
                      max={4}
                      step={0.05}
                      value={draft.default_style.line_spacing}
                      onChange={(e) =>
                        change({
                          ...draft,
                          default_style: {
                            ...draft.default_style,
                            line_spacing: Number(e.target.value)
                          }
                        })
                      }
                    />
                  </label>
                  <label>
                    Красная строка, мм
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step={0.5}
                      value={draft.default_style.first_line_mm}
                      onChange={(e) =>
                        change({
                          ...draft,
                          default_style: {
                            ...draft.default_style,
                            first_line_mm: Number(e.target.value)
                          }
                        })
                      }
                    />
                  </label>
                  <label>
                    Выравнивание
                    <select
                      value={draft.default_style.alignment}
                      onChange={(e) =>
                        change({
                          ...draft,
                          default_style: {
                            ...draft.default_style,
                            alignment: e.target
                              .value as DocumentTemplateInput["default_style"]["alignment"]
                          }
                        })
                      }
                    >
                      <option value="left">Слева</option>
                      <option value="center">По центру</option>
                      <option value="right">Справа</option>
                      <option value="justify">По ширине</option>
                    </select>
                  </label>
                  {dimensions.map(({ key, label }) => (
                    <label key={key}>
                      {label}, мм
                      <input
                        type="number"
                        min={key === "width_mm" || key === "height_mm" ? 50 : 0}
                        max={500}
                        value={draft.page_layout[key]}
                        onChange={(e) =>
                          change({
                            ...draft,
                            page_layout: { ...draft.page_layout, [key]: Number(e.target.value) }
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <label>
                  Разделы (по одному на строку)
                  <textarea
                    rows={5}
                    value={sectionText}
                    onChange={(e) => {
                      setSectionText(e.target.value);
                      setDirty(true);
                      setCreated(null);
                    }}
                  />
                </label>
                <label>
                  Референс PDF или DOCX
                  <input
                    type="file"
                    accept=".pdf,.docx"
                    disabled={references.length >= 5}
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = "";
                      if (file)
                        void run(async (signal) => {
                          const reference = await uploadTemplateReference(
                            projectId,
                            file,
                            signal,
                            setProgress
                          );
                          signal.throwIfAborted();
                          setReferences((old) => [...old, reference]);
                          setDirty(true);
                          setCreated(null);
                        });
                    }}
                  />
                </label>
                <small>
                  До 5 референсов. Найденные параметры можно проверить и применить отдельно.
                </small>
                {references.map((reference, index) => (
                  <div className={styles.reference} key={reference.source_id}>
                    <span>{reference.name}</span>
                    <button type="button" onClick={() => void analyze(reference)}>
                      Проверить оформление
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReferences((old) => old.filter((_, i) => i !== index));
                        setDirty(true);
                        setCreated(null);
                        setSample(null);
                        setAnalysisStatus("");
                      }}
                    >
                      Отвязать
                    </button>
                  </div>
                ))}
                {analysisStatus && <p role="status">{analysisStatus}</p>}
                {sample && (
                  <section aria-label="Результат анализа оформления">
                    <strong>
                      {sample.sample.method === "docx_declared"
                        ? "Явные настройки DOCX"
                        : "Размер первой страницы PDF"}
                    </strong>
                    <small>
                      DOCX: только общие явные параметры, без разрешения наследования стилей. PDF:
                      поля и шрифт не определяются. Неизвестные значения сохранятся из текущего
                      шаблона.
                    </small>
                    <dl>
                      {dimensions
                        .filter(({ key }) => sample.sample.page_layout[key] !== undefined)
                        .map(({ key, label }) => (
                          <div key={key}>
                            <dt>{label}, мм</dt>
                            <dd>{sample.sample.page_layout[key]}</dd>
                          </div>
                        ))}
                      {Object.entries(sample.sample.default_style).map(([key, value]) => (
                        <div key={key}>
                          <dt>{key}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <button
                      type="button"
                      disabled={
                        Object.keys(sample.sample.page_layout).length +
                          Object.keys(sample.sample.default_style).length ===
                        0
                      }
                      onClick={applySample}
                    >
                      Применить найденные параметры
                    </button>
                    <button type="button" onClick={() => setSample(null)}>
                      Не применять
                    </button>
                  </section>
                )}
                <div className={styles.actions}>
                  <button type="button" onClick={() => void save(true)}>
                    Сохранить как мой шаблон
                  </button>
                  {selection.custom && (
                    <button type="button" disabled={!dirty} onClick={() => void save(false)}>
                      Сохранить новую версию
                    </button>
                  )}
                </div>
              </fieldset>
              <div className={styles.preview} aria-label="Схематический предпросмотр документа">
                <small>Предпросмотр структуры и пропорций · не точная пагинация</small>
                <div
                  className={styles.paper}
                  style={{
                    aspectRatio:
                      Math.max(50, draft.page_layout.width_mm) +
                      " / " +
                      Math.max(50, draft.page_layout.height_mm),
                    padding: [
                      draft.page_layout.margin_top_mm / Math.max(50, draft.page_layout.height_mm),
                      draft.page_layout.margin_right_mm / Math.max(50, draft.page_layout.width_mm),
                      draft.page_layout.margin_bottom_mm /
                        Math.max(50, draft.page_layout.height_mm),
                      draft.page_layout.margin_left_mm / Math.max(50, draft.page_layout.width_mm)
                    ]
                      .map((n) => Math.min(45, Math.max(0, n * 100)) + "%")
                      .join(" "),
                    fontFamily: draft.default_style.font_family,
                    fontSize: Math.min(28, Math.max(8, draft.default_style.font_pt)) + "px",
                    lineHeight: draft.default_style.line_spacing,
                    textAlign: draft.default_style.alignment
                  }}
                >
                  <h4>{title || "Название документа"}</h4>
                  {sectionText
                    .split(/\r?\n/u)
                    .filter((line) => line.trim())
                    .slice(0, 40)
                    .map((line, i) => (
                      <div key={i}>
                        <strong>{line}</strong>
                        <p
                          style={{
                            textIndent: Math.min(50, draft.default_style.first_line_mm) + "px"
                          }}
                        >
                          Текст раздела…
                        </p>
                      </div>
                    ))}
                </div>
              </div>
              <fieldset disabled={busy}>
                <legend>Новый документ</legend>
                <label>
                  Название документа
                  <input
                    value={title}
                    maxLength={500}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setCreated(null);
                    }}
                  />
                </label>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={locked}
                    onChange={(e) => {
                      setLocked(e.target.checked);
                      setCreated(null);
                    }}
                  />
                  Закрепить параметры форматирования
                </label>
                {dirty && <small>Сначала сохраните изменения шаблона.</small>}
                <button
                  type="button"
                  disabled={dirty || !title.trim()}
                  onClick={() =>
                    void run(async (signal) => {
                      const document = await createDocumentDraft(
                        projectId,
                        {
                          template_id: selection.id,
                          template_revision: selection.revision,
                          title,
                          formatting_locked: locked
                        },
                        signal
                      );
                      signal.throwIfAborted();
                      setCreated(document);
                    })
                  }
                >
                  Создать черновик
                </button>
              </fieldset>
              {created && (
                <p role="status">
                  Черновик «{created.title}» сохранён. Версия {created.revision}. Откройте его в
                  разделе «Мои документы».
                </p>
              )}
            </div>
          )}
        </div>
      )}
      <DocumentEvidencePanel projectId={projectId} />
      <DocumentsV2GenerationWorkspace projectId={projectId} created={created} />
    </section>
  );
}
