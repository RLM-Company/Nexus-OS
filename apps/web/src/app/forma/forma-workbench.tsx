"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import styles from "./forma.module.css";
import { ComposerSourcePicker, type ComposerSources } from "../composer-handoff";
import type { FormaAgentState, ModelRecord, FormaBridge as Bridge } from "./forma-types";
import { exportFormaBundle, importFormaSource } from "./forma-bundle";
const FormaView = lazy(() => import("./forma-view"));
export const FORMA_SAMPLE = 'body = box(2, 1, 1) | bevel("all", 0.1)';
function download(bytes: Uint8Array, name: string, type: string) {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const messages: Record<string, string> = {
  FORMA_ACCESS_DENIED: "Войдите заново и откройте рабочий режим.",
  FORMA_NOT_INSTALLED: "Сначала установите локальный 3D-инструмент.",
  FORMA_CANCELLED: "Построение отменено.",
  FORMA_TIMEOUT: "Построение остановлено по времени. Упростите модель.",
  FORMA_BUSY: "Другая модель ещё строится на этом устройстве.",
  FORMA_RUNTIME_CHANGED: "Файлы 3D-инструмента изменились. Переустановите Forma.",
  FORMA_SOURCE_REJECTED: "Введите исходник Forma-Pipe размером до 32 КБ.",
  FORMA_EXTERNAL_IMPORT_NOT_SUPPORTED:
    "В этом режиме создаются модели из исходника. Загрузка внешних файлов пока недоступна.",
  FORMA_HISTORY_FULL: "Локальная история заполнена. Скачайте результат и удалите ненужные версии.",
  FORMA_AGENT_STALLED:
    "Агент повторяет неудачную попытку. Результаты сохранены; уточните задачу перед продолжением.",
  FORMA_AGENT_RESUME_REQUIRED: "Сначала продолжите или завершите предыдущую задачу.",
  FORMA_LIVE_MODEL_REQUIRED: "Для автономного моделирования нужна подключённая модель.",
  FORMA_AGENT_GOAL_REQUIRED: "Опишите, какую модель нужно получить.",
  FORMA_DIMENSIONS_INVALID: "Укажите три положительных размера в метрах: например 2 × 1 × 1."
};
export function FormaWorkbench({
  initialSource = FORMA_SAMPLE,
  composerSources,
  onDirtyChange,
  scope: providedScope,
  onUseObj,
  onSourceChange,
  targetRevision,
  readOnly = false,
  disabled = false
}: {
  initialSource?: string;
  composerSources?: ComposerSources;
  onDirtyChange?: (dirty: boolean) => void;
  scope?: string;
  onUseObj?: (bytes: Uint8Array) => boolean | void;
  onSourceChange?: (source: string) => void;
  targetRevision?: string;
  readOnly?: boolean;
  disabled?: boolean;
}) {
  const [bridge, setBridge] = useState<Bridge | null>(null);
  const [scope, setScope] = useState(providedScope ?? "");
  const [installed, setInstalled] = useState(false),
    [source, setSource] = useState(initialSource);
  const [records, setRecords] = useState<ModelRecord[]>([]),
    [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const active = useRef<{ id: string; bridge: Bridge; scope: string; agent?: boolean } | null>(
    null
  );
  const generation = useRef(0);
  const [agentSupported, setAgentSupported] = useState(false);
  const [agent, setAgent] = useState<FormaAgentState | null>(null);
  const [goal, setGoal] = useState("");
  const [size, setSize] = useState("");
  const [autoApply, setAutoApply] = useState(!!onUseObj);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const snapshot = {
    initialSource,
    source,
    targetRevision,
    readOnly,
    busy,
    disabled,
    composerSources,
    onSourceChange,
    onUseObj
  };
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const importId = useRef(0);
  useEffect(() => {
    onDirtyChange?.(source !== initialSource);
  }, [source, initialSource, onDirtyChange]);
  useEffect(() => {
    setSource(initialSource);
  }, [initialSource]);
  useEffect(() => {
    const epoch = ++generation.current;
    const candidate = (window as Window & { kosmoraDesktopForma?: Bridge }).kosmoraDesktopForma;
    const url = new URL(window.location.href);
    const key =
      providedScope ??
      "conversation:" +
        (url.searchParams.get("chat") ??
          url.pathname +
            ":" +
            (url.searchParams.get("surface") ?? url.searchParams.get("mode") ?? "work"));
    setScope(key);
    setRecords([]);
    setSelected("");
    setAgent(null);
    setAgentSupported(false);
    setBusy(false);
    setNotice("");
    if (candidate?.request) {
      setBridge(candidate);
      void Promise.all([
        candidate.request({ action: "status" }),
        candidate.request({ action: "history", scope: key })
      ])
        .then(([status, history]) => {
          if (generation.current !== epoch) return;
          setInstalled(status.ok && status.installed === true);
          setAgentSupported(status.agent_supported === true);
          if (status.agent_supported)
            void candidate
              .request({ action: "agent-status", scope: key })
              .then((reply) => {
                if (generation.current === epoch && reply.ok) {
                  setAgent(reply.agent ?? null);
                  if (reply.agent?.goal) setGoal(reply.agent.goal);
                  if (reply.agent?.dimensions) setSize(reply.agent.dimensions.join(" × "));
                }
              })
              .catch(() => undefined);
          if (history.ok && history.records) {
            setRecords(history.records);
            setSelected(history.records.at(-1)?.id ?? "");
          } else if (!history.ok)
            setNotice(
              messages[history.message ?? ""] ?? "Не удалось открыть локальную историю моделей."
            );
        })
        .catch(() => {
          if (generation.current === epoch)
            setNotice("Не удалось связаться с локальным инструментом.");
        });
    } else setBridge(null);
    return () => {
      generation.current++;
      const request = active.current;
      active.current = null;
      if (request)
        void request.bridge
          .request({ action: "cancel", scope: request.scope, id: request.id })
          .catch(() => undefined);
    };
  }, [providedScope]);
  useEffect(() => {
    if (!bridge || !agentSupported || !busy || !active.current?.agent) return;
    const epoch = generation.current;
    const timer = setInterval(() => {
      void bridge
        .request({ action: "agent-status", scope })
        .then((reply) => {
          if (generation.current === epoch && reply.ok) setAgent(reply.agent ?? null);
        })
        .catch(() => undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [bridge, agentSupported, busy, scope]);
  const record = records.find((r) => r.id === selected) ?? records.at(-1);
  useEffect(() => setConfirmDelete(false), [selected, scope]);
  const glb = record?.files.find((f) => f.name === "model.glb");
  const preview = record?.files.find((f) => f.name === "model.png");
  async function runAgent(resume = false) {
    if (!bridge || busy || disabled || readOnly) return;
    const epoch = generation.current,
      baseline = latest.current;
    const id = resume ? agent?.id : crypto.randomUUID();
    if (!id) return;
    let dimensions: number[] | undefined;
    if (!resume && size.trim()) {
      dimensions = size
        .trim()
        .replace(/(\d),(\d)/g, "$1.$2")
        .split(/[xх×;\s]+/)
        .map(Number);
      if (dimensions.length !== 3 || dimensions.some((n) => !Number.isFinite(n) || n <= 0)) {
        setNotice(messages.FORMA_DIMENSIONS_INVALID!);
        return;
      }
    }
    setBusy(true);
    setNotice("");
    active.current = { id, bridge, scope, agent: true };
    try {
      const reply = await bridge.request({
        action: resume ? "resume" : "agent",
        id,
        scope,
        source,
        goal,
        ...(dimensions ? { dimensions } : {})
      });
      if (generation.current !== epoch) return;
      if (!reply.ok) {
        setNotice(
          messages[reply.message ?? ""] ?? reply.message ?? "Не удалось завершить моделирование."
        );
        return;
      }
      if (reply.record) {
        const value = reply.record;
        setRecords((items) => [...items.filter((item) => item.id !== value.id), value]);
        setSelected(value.id);
        const unchanged =
          latest.current.initialSource === baseline.initialSource &&
          latest.current.targetRevision === baseline.targetRevision &&
          !latest.current.readOnly;
        if (unchanged) {
          setSource(value.source);
          latest.current.onSourceChange?.(value.source);
        }
        if (autoApply && latest.current.onUseObj && unchanged) {
          const obj = value.files.find((file) => file.name === "model.obj");
          const added = obj ? latest.current.onUseObj(decode(obj.data)) : false;
          setNotice(
            added === false
              ? "Модель готова; сцена не изменена. Проверьте ограничения импорта."
              : "Модель готова и добавлена в черновик сцены."
          );
        } else
          setNotice(
            unchanged
              ? "Агент завершил моделирование. Версия сохранена локально."
              : "Модель готова. Файл или сцена изменились во время работы; примените результат вручную."
          );
      }
      setAgent(reply.agent ?? null);
    } catch {
      if (generation.current === epoch)
        setNotice("Связь прервана. Состояние задачи сохранено; проверьте его перед продолжением.");
    } finally {
      if (generation.current === epoch) {
        await Promise.all([
          bridge.request({ action: "agent-status", scope }),
          bridge.request({ action: "history", scope })
        ])
          .then(([state, history]) => {
            if (generation.current !== epoch) return;
            if (state.ok) setAgent(state.agent ?? null);
            if (history.ok && history.records) setRecords(history.records);
          })
          .catch(() => undefined);
        if (generation.current === epoch) {
          setBusy(false);
          active.current = null;
        }
      }
    }
  }
  async function run(action: "install" | "build") {
    if (!bridge || busy || disabled) return;
    const epoch = generation.current;
    const id = crypto.randomUUID();
    setBusy(true);
    setNotice("");
    if (action === "build") active.current = { id, bridge, scope };
    try {
      const response = await bridge.request({
        action,
        ...(action === "build" ? { id, source, scope } : {})
      });
      if (epoch !== generation.current) return;
      if (!response.ok) {
        setNotice(
          messages[response.message ?? ""] ?? response.message ?? "Не удалось построить модель."
        );
        return;
      }
      if (action === "install") {
        setInstalled(true);
        setNotice("Локальный 3D-инструмент готов.");
      } else if (response.record) {
        const value = response.record;
        setRecords((previous) => [...previous.filter((r) => r.id !== value.id), value]);
        setSelected(value.id);
        setNotice("Модель построена на этом устройстве и сохранена локально.");
      }
    } catch {
      if (epoch === generation.current)
        setNotice("Связь с приложением прервана. Проверьте историю перед повтором.");
    } finally {
      if (epoch === generation.current) {
        setBusy(false);
        active.current = null;
      }
    }
  }
  async function importSource(file: File, fromChat = false) {
    if (busy || disabled || readOnly) return;
    const epoch = generation.current;
    const baseline = latest.current;
    const request = ++importId.current;
    if (file.size > 10000000) {
      setNotice("Пакет больше 10 МБ.");
      return;
    }
    try {
      const text = await importFormaSource(file.name, new Uint8Array(await file.arrayBuffer()));
      if (epoch !== generation.current || request !== importId.current) return;
      const current = latest.current;
      if (
        current.initialSource !== baseline.initialSource ||
        current.source !== baseline.source ||
        current.targetRevision !== baseline.targetRevision ||
        current.readOnly ||
        current.disabled ||
        current.busy ||
        (fromChat && !current.composerSources)
      ) {
        setNotice(
          "Файл или сцена изменились во время импорта. Повторите импорт для текущей версии."
        );
        return;
      }
      if (
        current.source.trim() &&
        current.source !== FORMA_SAMPLE &&
        text !== current.source &&
        !window.confirm("Заменить текущий исходник? Несохранённые правки будут потеряны.")
      )
        return;
      setSource(text);
      current.onSourceChange?.(text);
      setNotice("Исходник импортирован. Постройте модель, чтобы проверить её заново.");
    } catch {
      if (epoch === generation.current && request === importId.current)
        setNotice("Не удалось прочитать исходник или проверить пакет.");
    }
  }

  return (
    <section className={styles.panel} aria-label="3D-моделирование Forma">
      <header className={styles.toolbar}>
        <strong>3D-модель</strong>
        <span>Локально · Forma</span>
      </header>
      {bridge && installed && agentSupported && (
        <details open>
          <summary>Моделирование с агентом</summary>
          <label className={styles.field}>
            Задача для 3D-агента
            <textarea
              value={goal}
              maxLength={4000}
              placeholder="Создай ящик для игровой сцены, затем проверь размеры и сетку"
              disabled={busy || disabled || readOnly || !!agent?.can_resume}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <label className={styles.field}>
            Проверять ширину × высоту × глубину, м (необязательно)
            <input
              value={size}
              placeholder="2 × 1 × 1"
              disabled={busy || disabled || readOnly || !!agent?.can_resume}
              onChange={(e) => setSize(e.target.value)}
            />
          </label>
          {onUseObj && (
            <label>
              <input
                type="checkbox"
                checked={autoApply}
                disabled={busy}
                onChange={(e) => setAutoApply(e.target.checked)}
              />{" "}
              Добавить готовую модель в черновик сцены
            </label>
          )}
          <p>
            Агент использует подключённую модель и локальную Forma. Исходник и метрики передаются
            модели; превью — при поддержке изображений. Готовые версии сохраняются на этом ПК.
          </p>
          <div className={styles.toolbar}>
            {!agent?.can_resume && (
              <button
                type="button"
                disabled={busy || disabled || readOnly || !goal.trim()}
                onClick={() => void runAgent()}
              >
                Запустить 3D-агента
              </button>
            )}
            {agent?.can_resume && (
              <>
                <button
                  type="button"
                  disabled={busy || disabled || readOnly}
                  onClick={() => void runAgent(true)}
                >
                  Продолжить моделирование
                </button>
                <button
                  type="button"
                  disabled={busy || disabled}
                  onClick={() => {
                    const epoch = generation.current;
                    setBusy(true);
                    void bridge
                      .request({ action: "discard", scope, id: agent.id })
                      .then((reply) => {
                        if (generation.current !== epoch) return;
                        if (reply.ok) {
                          setAgent(null);
                          setNotice("Задача завершена. Готовые версии сохранены.");
                        } else
                          setNotice(
                            messages[reply.message ?? ""] ??
                              "Не удалось завершить предыдущую задачу."
                          );
                      })
                      .catch(() => {
                        if (generation.current === epoch)
                          setNotice("Не удалось связаться с приложением.");
                      })
                      .finally(() => {
                        if (generation.current === epoch) setBusy(false);
                      });
                  }}
                >
                  Завершить задачу, сохранив версии
                </button>
              </>
            )}
          </div>
          {agent && (
            <div role="status" aria-label="Ход 3D-моделирования">
              <p>{agent.message}</p>
              <p>
                Запросы: {agent.calls} · Построения агента: {agent.builds} ·{" "}
                {agent.status === "completed" ? "Завершено" : busy ? "В работе" : "Остановлено"}
              </p>
              {agent.chat_id && !busy && (
                <a href={`/?chat=${encodeURIComponent(agent.chat_id)}`}>Журнал 3D-агента</a>
              )}
            </div>
          )}
        </details>
      )}
      {bridge && installed && !agentSupported && (
        <p>Для автономного моделирования обновите приложение Kosmora.</p>
      )}
      {composerSources && (
        <ComposerSourcePicker
          sources={composerSources}
          target="forma"
          disabled={busy || disabled || readOnly}
          onPick={(item) => {
            if ("content" in item) void importSource(new File([item.content], "model.forma"), true);
          }}
        />
      )}
      <label className={styles.field}>
        Исходник Forma-Pipe
        <textarea
          value={source}
          maxLength={32000}
          spellCheck={false}
          onChange={(e) => {
            setSource(e.target.value);
            onSourceChange?.(e.target.value);
          }}
          disabled={busy || disabled || readOnly}
        />
      </label>
      <div className={styles.toolbar}>
        <label className={styles.import}>
          Импорт исходника или пакета
          <input
            type="file"
            accept=".forma,.zip"
            disabled={busy || disabled || readOnly}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void importSource(file);
            }}
          />
        </label>
        {bridge && !installed && (
          <button type="button" disabled={busy || disabled} onClick={() => void run("install")}>
            {busy ? "Подготовка…" : "Установить Forma"}
          </button>
        )}
        {bridge && installed && (
          <button
            type="button"
            disabled={busy || disabled || !source.trim()}
            onClick={() => void run("build")}
          >
            {busy ? "Построение…" : "Построить модель"}
          </button>
        )}
        {active.current && busy && (
          <button
            type="button"
            onClick={() => {
              const request = active.current;
              if (request)
                void request.bridge.request({
                  action: "cancel",
                  scope: request.scope,
                  id: request.id
                });
            }}
          >
            Отменить
          </button>
        )}
        <button
          type="button"
          onClick={() => download(new TextEncoder().encode(source), "model.forma", "text/plain")}
        >
          Скачать исходник
        </button>
        <a href="https://github.com/wrong-nebula/forma" target="_blank" rel="noreferrer">
          Forma · GPL-3.0-or-later
        </a>
      </div>
      {!bridge && (
        <p>
          Для построения откройте Games, Koswork или Koscode в приложении Kosmora для Windows.
          Модель создаётся на вашем устройстве.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {record && (
        <>
          <label className={styles.field}>
            Версия модели
            <select value={record.id} onChange={(e) => setSelected(e.target.value)}>
              {records.map((r, i) => (
                <option key={r.id} value={r.id}>
                  {i + 1} · {new Date(r.created_at).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          {record.source !== source && (
            <p role="status">
              Просмотр относится к сохранённой версии. Постройте модель заново, чтобы применить
              текущий исходник.
            </p>
          )}
          {glb && (
            <Suspense fallback={<p>Открытие 3D…</p>}>
              <FormaView key={record.id} data={glb.data} fallback={preview?.data} />
            </Suspense>
          )}
          <div className={styles.toolbar}>
            <button
              type="button"
              onClick={() => {
                void exportFormaBundle(record)
                  .then((bytes) => download(bytes, "forma-model.zip", "application/zip"))
                  .catch(() => setNotice("Не удалось проверить и собрать пакет модели."));
              }}
            >
              Скачать пакет модели
            </button>
            <button
              type="button"
              disabled={busy || disabled || readOnly}
              onClick={() => {
                setSource(record.source);
                onSourceChange?.(record.source);
              }}
            >
              Взять исходник версии
            </button>
            {onUseObj && (
              <button
                type="button"
                disabled={
                  busy ||
                  disabled ||
                  record.source !== source ||
                  record.analysis?.coordinate_system !== "Y_UP_METRES_V1"
                }
                onClick={() => {
                  const obj = record.files.find((file) => file.name === "model.obj");
                  if (obj) onUseObj(decode(obj.data));
                }}
              >
                Добавить в сцену
              </button>
            )}
            {onUseObj && record.analysis?.coordinate_system !== "Y_UP_METRES_V1" && (
              <p>
                Перед добавлением старой версии в сцену постройте её заново: новый экспорт
                использует метры и ось Y вверх.
              </p>
            )}
            {record.files.map((file) => (
              <button
                key={file.name}
                type="button"
                onClick={() =>
                  download(
                    decode(file.data),
                    file.name,
                    file.name.endsWith("png") ? "image/png" : "application/octet-stream"
                  )
                }
              >
                Скачать {file.name.split(".").at(-1)?.toUpperCase()}
              </button>
            ))}
          </div>
          <details>
            <summary>Проверка результата</summary>
            {record.analysis && (
              <p>
                Вершины: {record.analysis.vertices} · Треугольники: {record.analysis.triangles} ·
                Размеры, м:{" "}
                {record.analysis.bounds.size.map((n) => Number(n.toPrecision(6))).join(" × ")}.{" "}
                {record.analysis.warnings.length
                  ? "Предупреждения: " + record.analysis.warnings.join(", ")
                  : "Открытых и неманифолдных рёбер не обнаружено."}
              </p>
            )}
            {record.assessment && (
              <p>
                Оценка агента: {record.assessment.summary}{" "}
                {record.assessment.preview_used
                  ? "Превью передано модели."
                  : "Без визуальной оценки моделью: использованы исходник и метрики."}
              </p>
            )}
            <p>
              {record.engine} · исходник {record.source_sha256}
            </p>
            {record.files.map((file) => (
              <p key={file.name}>
                {file.name}: {file.bytes} байт · SHA-256 {file.sha256}
              </p>
            ))}
            <p>
              Это проверка файлов. Она не подтверждает соответствие модели художественному заданию.
            </p>
            <p>История хранится локально: до 64 версий и 25 МБ в рабочей области.</p>
            {!confirmDelete ? (
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>
                Удалить выбранную версию
              </button>
            ) : (
              <div className={styles.toolbar}>
                <span>Удалить эту локальную версию?</span>
                <button
                  type="button"
                  disabled={busy || !bridge}
                  onClick={() => {
                    const epoch = generation.current;
                    setBusy(true);
                    void bridge
                      ?.request({ action: "remove", scope, id: record.id })
                      .then((reply) => {
                        if (generation.current !== epoch) return;
                        if (reply.ok && reply.records) {
                          setRecords(reply.records);
                          setSelected(reply.records.at(-1)?.id ?? "");
                          setConfirmDelete(false);
                        } else setNotice("Не удалось удалить версию.");
                      })
                      .catch(() => {
                        if (generation.current === epoch)
                          setNotice("Не удалось связаться с приложением.");
                      })
                      .finally(() => {
                        if (generation.current === epoch) setBusy(false);
                      });
                  }}
                >
                  Удалить версию
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)}>
                  Оставить
                </button>
              </div>
            )}
          </details>
        </>
      )}
    </section>
  );
}
