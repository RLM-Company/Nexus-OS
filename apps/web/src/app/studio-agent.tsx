"use client";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatImageAttachment } from "@cosmora/contracts";
import { makeStarter } from "./games/studio-kit";
import { importObjModel, type ImportedModel } from "./games/game-model-import";
import { GAME_MODEL_MAX_BYTES } from "@cosmora/contracts/game-project-v2";
import { ChatResponse } from "./chat-response";
import { Pet } from "./pet";
import { WorkspaceIcon as Icon } from "./workspace-icons";
import { prepareChatImage } from "./prepare-chat-image";
import { readStudioAgentDraft, writeStudioAgentDraft } from "./studio-agent-drafts";
import { ComposerSourcePicker, type ComposerSources } from "./composer-handoff";
import "./studio-agent.css";
const modes = {
  sites: {
    name: "Сайты",
    title: "Какой сайт создадим?",
    placeholder: "Опишите идею сайта или приложите пример…",
    role: "Ты веб-дизайнер и frontend-разработчик. Продумай структуру, адаптивность, визуальную иерархию и действия пользователя.",
    fields: ["Страницы", "Аудитория", "Интерактивность"],
    ideas: ["Лендинг", "Портфолио", "Интернет-магазин"],
    action: "Собрать сайт"
  },
  games: {
    name: "Игры · 3D",
    title: "Какую игру создадим?",
    placeholder: "Расскажите о мире игры, персонажах и механиках…",
    role: "Ты разработчик 3D-игр и геймдизайнер. Проектируй игровой цикл, геометрию мира, камеру, управление, коллизии, свет, состояния, модели и тесты. Отделяй план полной игры от первого реализуемого уровня в web3d_sandbox.",
    fields: ["Мир и уровни", "Камера и управление", "Механики и физика"],
    ideas: ["Приключение", "Симулятор", "Головоломка"],
    action: "Создать 3D-проект"
  },
  presentations: {
    name: "Презентации",
    title: "О чём презентация?",
    placeholder: "Укажите тему, аудиторию и желаемый результат…",
    role: "Ты редактор и дизайнер презентаций. Построй связную историю, предложи последовательность слайдов, тезисы и композицию. Не выдумывай факты.",
    fields: ["Аудитория", "Задача выступления", "Структура"],
    ideas: ["Защита проекта", "Питч продукта", "Доклад"],
    action: "Собрать слайды"
  },
  research: {
    name: "Исследования",
    title: "Что исследуем?",
    placeholder: "Задайте вопрос или опишите гипотезу…",
    role: "Ты исследователь. Уточни гипотезу и подготовь поисковый вопрос. Не имитируй поиск и не выдумывай источники.",
    fields: ["Период", "География", "Источники"],
    ideas: ["Сравнение", "Проверка фактов", "Обзор рынка"],
    action: "К поиску"
  }
} as const;
type Mode = keyof typeof modes;
const examples = {
  sites: [
    "Создай лендинг для запуска продукта. Покажи, как он работает, и добавь форму заявки.",
    "Собери портфолио архитектора с галереей проектов и крупной типографикой.",
    "Спроектируй магазин одежды с фильтрами, карточками и корзиной."
  ],
  games: [
    "Спроектируй 3D-приключение в заброшенной подводной лаборатории. Игрок восстанавливает питание и открывает отсеки.",
    "Сделай 3D-симулятор горной экспедиции с изменением погоды и выбором маршрута.",
    "Создай пространственную головоломку в 3D с подвижными стенами и переключателями."
  ],
  presentations: [
    "Подготовь защиту проекта. Раскрой проблему, подход, результаты и выводы.",
    "Собери питч для инвесторов. Начни с потребности клиента и покажи продукт.",
    "Сделай доклад с хронологией, картами и ссылками на источники."
  ],
  research: [
    "Сравни подходы к хранению энергии в Японии и Германии.",
    "Проверь тезис по первичным источникам и разбери возражения.",
    "Исследуй рынок образовательных платформ за последние три года."
  ]
};
type Style = { name: string; note: string; color: string };
const initial: Style[] = [
  {
    name: "Минимализм",
    note: "Светлый фон, чёткая сетка, спокойная типографика",
    color: "#7851eb"
  },
  { name: "Кино", note: "Глубокие тени, мягкий боковой свет и тёплые блики", color: "#db753d" },
  {
    name: "Редакционный",
    note: "Крупные заголовки с засечками, асимметрия, фактурные детали",
    color: "#216458"
  }
];
const key = "kosmora.studio.styles.v1";
type Turn = {
  finished?: boolean;
  role: "user" | "assistant";
  content: string;
  images?: ChatImageAttachment[];
};
const url = (img: ChatImageAttachment) => "data:" + img.media_type + ";base64," + img.data_base64;
const Receiver = createContext<{ current: null | ((v: string) => boolean) } | null>(null);
export function useStudioBrief(fn: (value: string) => boolean) {
  const slot = useContext(Receiver);
  useEffect(() => {
    if (!slot) return;
    slot.current = fn;
    return () => {
      if (slot.current === fn) slot.current = null;
    };
  }, [fn, slot]);
}
export function AgentRoom({
  mode,
  children,
  drafts,
  composerSources,
  roomKey
}: {
  mode: Mode;
  children: ReactNode;
  drafts?: Map<string, string>;
  composerSources?: ComposerSources;
  roomKey?: string;
}) {
  const [preview, inspect] = useState<ChatImageAttachment>();
  const viewer = useRef<HTMLDialogElement>(null);
  const spec = modes[mode],
    [tools, setTools] = useState(false),
    [draft, setDraft] = useState(
      () => (roomKey && drafts?.get(roomKey)) || readStudioAgentDraft(roomKey) || ""
    ),
    [turns, setTurns] = useState<Turn[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [panel, open] = useState(""),
    [images, setImages] = useState<ChatImageAttachment[]>([]),
    [styles, save] = useState<Style[]>([]),
    [active, choose] = useState<Style>(),
    [fields, edit] = useState(["", "", ""]),
    [name, rename] = useState(""),
    [note, describe] = useState(""),
    [color, tint] = useState("#7544ee");
  const file = useRef<HTMLInputElement>(null),
    area = useRef<HTMLTextAreaElement>(null),
    receiver = useRef<null | ((v: string) => boolean)>(null),
    chat = useRef(""),
    abort = useRef<AbortController | null>(null),
    last = useRef<HTMLDivElement>(null),
    pending = useRef({ data: "", id: "" });
  // Text only. Keep the in-memory map for this page and the bounded copy for
  // reload recovery. An unmounted request cannot erase a newer draft.
  useEffect(() => {
    if (!roomKey) return;
    if (drafts) {
      if (draft) drafts.set(roomKey, draft);
      else drafts.delete(roomKey);
    }
    writeStudioAgentDraft(roomKey, draft);
  }, [draft, drafts, roomKey]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "[]") as Style[];
      if (Array.isArray(saved))
        save(
          saved.filter(
            (x) =>
              x &&
              typeof x.name === "string" &&
              typeof x.note === "string" &&
              /^#[a-f0-9]{6}$/i.test(x.color)
          )
        );
    } catch {
      /* Storage may be disabled. */
    }
    const params = new URLSearchParams(location.search);
    if (
      params.has("work_id") ||
      params.has("project") ||
      (mode === "presentations" && params.has("deck"))
    )
      setTools(true);
    return () => abort.current?.abort();
  }, [mode]);
  useEffect(() => {
    if (turns.length && !tools) last.current?.scrollIntoView({ block: "nearest" });
  }, [turns, tools]);
  const [third, setThird] = useState(false),
    [night, setNight] = useState(false),
    [model, setModel] = useState<ImportedModel>();
  const extras = [
    mode === "games"
      ? [
          "3D",
          third ? "Камера от третьего лица" : "Камера от первого лица",
          night ? "Ночь" : "День",
          model ? "Локальная модель " + model.name + " (геометрия доступна в ZIP)" : ""
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
    ...fields.map((v, i) => (v.trim() ? spec.fields[i] + ": " + v.trim() : "")),
    active ? "Стиль «" + active.name + "». " + active.note + ". Акцент " + active.color : ""
  ]
    .filter(Boolean)
    .join("\n");
  function persist(next: Style[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      save(next);
      return true;
    } catch {
      setError("Не удалось сохранить стиль в этом браузере.");
      return false;
    }
  }
  async function add(files: File[]) {
    if (!files.length || busy) return;
    if (files.length + images.length > 2) {
      setError("Можно приложить до двух изображений.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      setImages([...images, ...(await Promise.all(files.map(prepareChatImage)))]);
    } catch {
      setError("Проверьте файлы. Подойдут PNG и JPEG до 20 МБ.");
    } finally {
      setBusy(false);
    }
  }
  function apply(text: string) {
    if (!text.trim() || busy) return;
    if (receiver.current?.(text.trim())) {
      setTools(true);
      setError("");
      open("");
    } else setError("Проверьте длину задания или откройте нужный инструмент в рабочей области.");
  }
  async function send() {
    if (busy || !draft.trim()) return;
    const text = draft.trim(),
      content = [
        chat.current
          ? ""
          : spec.role +
            " Обсуди задачу с пользователем. Дай конкретные предложения и подготовь задание для сборки. Не утверждай, что проект уже собран.",
        text,
        extras
      ]
        .filter(Boolean)
        .join("\n\n");
    const posted: Turn = {
      role: "user",
      content: [text, extras].filter(Boolean).join("\n"),
      images
    };
    setError("");
    open("");
    if (location.protocol === "file:") {
      setTurns([...turns, posted]);
      setDraft("");
      setImages([]);
      setError("Автономное превью. Запрос остался здесь. Для ответа ИИ нужен сервер Kosmora.");
      return;
    }
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    const signal = controller.signal;
    let sent = false;
    try {
      const path =
        "/api/v1/chats" +
        (chat.current ? "/" + encodeURIComponent(chat.current) + "/messages" : "");
      const body = {
        ...(chat.current ? { content } : { initial_message: content, mode: "kosmora" }),
        attachments: images
      };
      const data = JSON.stringify([path, body]);
      if (pending.current.data !== data) pending.current = { data, id: crypto.randomUUID() };
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, client_message_id: pending.current.id }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
      });
      if (!response.ok) throw Error();
      const accepted = (await response.json()) as { chat: { id: string }; run_id: string };
      if (!accepted.chat?.id || !accepted.run_id) throw Error();
      sent = true;
      chat.current = accepted.chat.id;
      pending.current = { data: "", id: "" };
      setTurns([...turns, posted]);
      setDraft("");
      setImages([]);
      for (let i = 0; i < 120 && !signal.aborted; i++) {
        await new Promise((r) => setTimeout(r, i < 10 ? 800 : 2000));
        const detail = await fetch("/api/v1/chats/" + encodeURIComponent(chat.current), {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
        });
        if (!detail.ok) throw Error();
        const msg = (
          (await detail.json()) as {
            messages: { role: string; run_id: string; content: string; status: string }[];
          }
        ).messages.find(
          (m: { run_id: string; role: string }) =>
            m.run_id === accepted.run_id && m.role === "assistant"
        );
        if (msg?.content)
          setTurns([
            ...turns,
            posted,
            { role: "assistant", content: msg.content, finished: msg.status === "completed" }
          ]);
        if (msg?.status === "completed") return;
        if (["failed", "cancelled"].includes(msg?.status ?? "")) {
          setError("Ответ прерван. Проверьте диалог в истории чатов.");
          return;
        }
      }
      throw Error();
    } catch {
      if (!signal.aborted)
        setError(
          sent
            ? "Сообщение принято. Проверьте ответ в истории чатов."
            : "Не удалось подтвердить отправку. Черновик сохранён в поле ввода."
        );
    } finally {
      setBusy(false);
    }
  }
  const pop = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panel) pop.current?.scrollIntoView({ block: "nearest" });
  }, [panel]);
  const toggle = (v: string) => open(panel === v ? "" : v);
  return (
    <Receiver.Provider value={receiver}>
      <dialog className="ref26" ref={viewer} onClose={() => inspect(undefined)}>
        <button type="button" aria-label="Закрыть референс" onClick={() => viewer.current?.close()}>
          <Icon name="close" />
        </button>
        {preview && (
          <>
            <img alt={preview.name} src={url(preview)} />
            <p>{preview.name}</p>
            <div>
              {images.map((image, i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={preview === image}
                  onClick={() => inspect(image)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          </>
        )}
      </dialog>
      <div className="room-bar">
        <span>
          <Icon name={mode} />
          {spec.name}
        </span>
        <button type="button" aria-pressed={tools} onClick={() => setTools(!tools)}>
          <Icon name={tools ? "chats" : "studio"} />
          {tools ? "К диалогу" : "Рабочая область"}
        </button>
      </div>
      <div
        hidden={tools}
        className="agent-room"
        data-empty={!turns.length}
        onKeyDown={(e) => {
          if (e.key === "Escape" && panel) {
            open("");
            area.current?.focus();
          }
        }}
      >
        {!turns.length ? (
          <div className="room-title">
            <Pet />
            <h2>{spec.title}</h2>
            <p>
              {
                {
                  sites: "От первого экрана до адаптивного сайта",
                  games: "Спроектируем мир, управление и физику в 3D",
                  research: "Сравним источники и проверим выводы",
                  presentations: "От структуры рассказа до готовых слайдов"
                }[mode]
              }
            </p>
          </div>
        ) : (
          <div className="room-log" role="log">
            {turns.map((t, i) => (
              <article key={i} data-role={t.role}>
                {t.role === "assistant" && <strong>Kosmora · {spec.name}</strong>}
                {t.images?.map((img, j) => (
                  <img key={j} alt={img.name} src={url(img)} />
                ))}
                {t.role === "assistant" ? (
                  <ChatResponse
                    assistant
                    content={t.content}
                    complete={!!t.finished}
                    streaming={!t.finished && busy}
                    responseStatus={t.finished ? "completed" : busy ? "streaming" : "failed"}
                  />
                ) : (
                  <p>{t.content}</p>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDraft(t.content);
                    area.current?.focus();
                  }}
                >
                  В черновик
                </button>
                <button
                  type="button"
                  disabled={busy || (t.role === "assistant" && !t.finished)}
                  onClick={() => apply(t.content)}
                >
                  {spec.action} →
                </button>
              </article>
            ))}
            <div ref={last} />
          </div>
        )}
        {busy && <p role="status">Обработка…</p>}
        {composerSources && (
          <ComposerSourcePicker
            sources={composerSources}
            target="agent"
            disabled={busy}
            onPick={(item) => {
              if ("content" in item) {
                const next = draft ? draft + "\n\n" + item.content : item.content;
                if (next.length > 7000) {
                  setError(
                    "Вместе с этим текстом получится больше 7 000 символов. Сократите текст или откройте его в Canvas."
                  );
                  return;
                }
                setDraft(next);
              } else {
                if (images.some((img) => img.data_base64 === item.data_base64)) {
                  setError("Изображение уже добавлено.");
                  return;
                }
                if (images.length >= 2) {
                  setError("Можно приложить до двух изображений.");
                  return;
                }
                setImages([...images, item]);
              }
              setError("");
              area.current?.focus();
            }}
          />
        )}

        <div
          className="room-box"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void add(Array.from(e.dataTransfer.files));
          }}
        >
          {(images.length > 0 || active || fields.some(Boolean)) && (
            <div className="room-pins">
              {images.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    inspect(images[0]);
                    viewer.current?.showModal();
                  }}
                >
                  Посмотреть · {images.length}
                </button>
              )}
              {images.map((img, i) => (
                <button
                  type="button"
                  key={i}
                  title={"Убрать " + img.name}
                  onClick={() => setImages(images.filter((_, k) => k !== i))}
                >
                  <img src={url(img)} alt={img.name} /> ×
                </button>
              ))}
              {active && (
                <button type="button" onClick={() => choose(undefined)}>
                  <i style={{ background: active.color }} />
                  {active.name} ×
                </button>
              )}
              {fields.some(Boolean) && (
                <button type="button" onClick={() => open("fields")}>
                  Параметры · {fields.filter(Boolean).length}
                </button>
              )}
            </div>
          )}
          <textarea
            ref={area}
            aria-label="Сообщение агенту"
            rows={2}
            placeholder={spec.placeholder}
            value={draft}
            maxLength={7000}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void add(Array.from(e.clipboardData.files));
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="room-controls">
            <input
              hidden
              ref={file}
              type="file"
              accept="image/png,image/jpeg"
              multiple
              onChange={(e) => {
                void add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={busy}
              title="Добавить референсы"
              onClick={() => file.current?.click()}
            >
              <Icon name="paperclip" />
              <span>Референсы</span>
            </button>
            {mode !== "research" && (
              <button
                type="button"
                aria-expanded={panel === "style"}
                onClick={() => toggle("style")}
              >
                <Icon name="paintbrush" />
                Стиль
              </button>
            )}
            <button
              type="button"
              aria-expanded={panel === "fields"}
              onClick={() => toggle("fields")}
            >
              <Icon name="settings" />
              {mode === "games"
                ? "Мир и механики"
                : mode === "sites"
                  ? "Структура"
                  : mode === "research"
                    ? "Условия"
                    : "План"}
            </button>
            <button
              type="button"
              className="room-send"
              aria-label="Отправить агенту"
              disabled={!draft.trim() || busy}
              onClick={() => void send()}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="2"
              >
                <path d="M12 20V4m-7 7 7-7 7 7" />
              </svg>
            </button>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {panel && (
          <section className="room-pop" ref={pop}>
            <button
              type="button"
              className="room-close"
              aria-label="Закрыть"
              onClick={() => open("")}
            >
              <Icon name="close" />
            </button>
            {panel === "fields" ? (
              <>
                <strong>{spec.name} · параметры задания</strong>
                {mode === "games" && (
                  <div className="room-pins">
                    {["От первого лица", "От третьего лица"].map((v, i) => (
                      <button
                        type="button"
                        aria-pressed={third === !!i}
                        key={v}
                        onClick={() => setThird(!!i)}
                      >
                        {v}
                      </button>
                    ))}
                    {["День", "Ночь"].map((v, i) => (
                      <button
                        type="button"
                        aria-pressed={night === !!i}
                        key={v}
                        onClick={() => setNight(!!i)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                )}
                {spec.fields.map((label, i) => (
                  <label key={label}>
                    {label}
                    <input
                      maxLength={280}
                      value={fields[i]}
                      onChange={(e) => edit(fields.map((x, k) => (k === i ? e.target.value : x)))}
                    />
                  </label>
                ))}
                {mode === "games" && (
                  <>
                    <label>
                      3D-модель · OBJ до 2048 вершин
                      <input
                        type="file"
                        accept=".obj"
                        onChange={(e) => {
                          void (async () => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (!f) return;
                            setError("");
                            try {
                              if (f.size > GAME_MODEL_MAX_BYTES) throw Error();
                              setModel(
                                importObjModel("model.obj", new Uint8Array(await f.arrayBuffer()))
                              );
                            } catch {
                              setError("Проверьте размер и геометрию модели OBJ.");
                            }
                          })();
                        }}
                      />
                    </label>
                    {model && (
                      <button type="button" onClick={() => setModel(undefined)}>
                        Убрать модель ·{" "}
                        {model.data.split("\n").filter((l) => l.startsWith("v ")).length} вершин ×
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const bundle = makeStarter(
                          [draft, extras].join("\n"),
                          active?.color ?? "#7658c8",
                          third,
                          night,
                          model?.data
                        );
                        const href = URL.createObjectURL(
                          new Blob([new Uint8Array(bundle)], { type: "application/zip" })
                        );
                        const a = document.createElement("a");
                        a.href = href;
                        a.download = "Kosmora-3D.zip";
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(href), 30000);
                      }}
                    >
                      <Icon name="download" />
                      Скачать стартовый проект Three.js
                    </button>
                    <small>
                      В ZIP — исходники сцены, камера, освещение, движение и коллизии. Модель OBJ
                      остаётся на устройстве. Идея игры сохраняется в задании.
                    </small>
                  </>
                )}
                <button type="button" className="accept26" onClick={() => open("")}>
                  Готово
                </button>
              </>
            ) : (
              <>
                <strong>Стиль проекта</strong>
                <div className="room-pins palette26">
                  {[...initial, ...styles].map((s, i) => (
                    <span key={i}>
                      <button
                        type="button"
                        onClick={() => {
                          choose(s);
                          open("");
                        }}
                        title={s.note}
                        aria-pressed={active === s}
                      >
                        <i style={{ background: s.color, color: s.color }}>
                          <span>Aa</span>
                        </i>
                        {s.name}
                        <small>{s.note}</small>
                      </button>
                      {i >= initial.length && (
                        <button
                          type="button"
                          aria-label={"Удалить " + s.name}
                          onClick={() => {
                            if (persist(styles.filter((x) => x !== s)) && active === s)
                              choose(undefined);
                          }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
                <label>
                  Свой стиль
                  <input
                    placeholder="Название"
                    maxLength={32}
                    value={name}
                    onChange={(e) => rename(e.target.value)}
                  />
                </label>
                <label>
                  Визуальный язык
                  <input
                    placeholder="Шрифты, материалы, свет, настроение…"
                    maxLength={480}
                    value={note}
                    onChange={(e) => describe(e.target.value)}
                  />
                </label>
                <div className="room-pins">
                  <input
                    type="color"
                    aria-label="Цвет акцента"
                    value={color}
                    onChange={(e) => tint(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!name.trim() || !note.trim()}
                    onClick={() => {
                      const s = { name: name.trim(), note: note.trim(), color };
                      if (persist([...styles, s])) {
                        choose(s);
                        rename("");
                        describe("");
                        open("");
                      }
                    }}
                  >
                    Сохранить в браузере
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {!panel && (
          <div className="room-ideas">
            {!draft.trim() &&
              !turns.length &&
              spec.ideas.map((v, i) => (
                <button
                  type="button"
                  key={v}
                  onClick={() => {
                    setDraft(examples[mode][i]!);
                    area.current?.focus();
                  }}
                >
                  {v}
                </button>
              ))}
            {draft.trim() && (
              <button
                type="button"
                disabled={busy || !!images.length}
                onClick={() => apply([draft, extras].filter(Boolean).join("\n"))}
              >
                {spec.action} →
              </button>
            )}
          </div>
        )}
        {!!images.length && (
          <small>
            Изображения отправятся в чат. В рабочую область можно перенести текст ответа.
          </small>
        )}
      </div>
      <div className="room-tools" hidden={!tools}>
        {children}
      </div>
    </Receiver.Provider>
  );
}
