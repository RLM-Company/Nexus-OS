"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import styles from "./forma.module.css";
const FormaView = lazy(() => import("./forma-view"));
type ModelFile = { name: string; bytes: number; sha256: string; data: string };
type ModelRecord = {
  id: string;
  created_at: string;
  source: string;
  source_sha256: string;
  engine: string;
  files: ModelFile[];
};
type Reply = {
  ok: boolean;
  message?: string;
  installed?: boolean;
  records?: ModelRecord[];
  record?: ModelRecord;
};
type Bridge = {
  request(input: { action: string; scope?: string; id?: string; source?: string }): Promise<Reply>;
};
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
  FORMA_HISTORY_FULL:
    "Локальная история заполнена. Скачайте результат и используйте другую рабочую область."
};
export function FormaWorkbench({
  initialSource = FORMA_SAMPLE,
  scope: providedScope,
  onUseObj,
  onSourceChange,
  readOnly = false,
  disabled = false
}: {
  initialSource?: string;
  scope?: string;
  onUseObj?: (bytes: Uint8Array) => void;
  onSourceChange?: (source: string) => void;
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
  const active = useRef<{ id: string; bridge: Bridge; scope: string } | null>(null);
  const generation = useRef(0);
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
  const record = records.find((r) => r.id === selected) ?? records.at(-1);
  const glb = record?.files.find((f) => f.name === "model.glb");
  const preview = record?.files.find((f) => f.name === "model.png");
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
  return (
    <section className={styles.panel} aria-label="3D-моделирование Forma">
      <header className={styles.toolbar}>
        <strong>3D-модель</strong>
        <span>Локально · Forma</span>
      </header>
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
                disabled={busy || disabled || record.source !== source}
                onClick={() => {
                  const obj = record.files.find((file) => file.name === "model.obj");
                  if (obj) onUseObj(decode(obj.data));
                }}
              >
                Добавить в сцену
              </button>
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
          </details>
        </>
      )}
    </section>
  );
}
