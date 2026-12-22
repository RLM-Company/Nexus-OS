"use client";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isChatTextFilename, type ChatAttachment } from "@cosmora/contracts/chat-attachments";
import type { FormaBridge } from "./forma/forma-types";
import { downloadText } from "./chat-response";
import { WorkspaceIcon, type IconName } from "./workspace-icons";
import {
  chatMaterials,
  draftId,
  localMaterial,
  type Material,
  type TabMessage
} from "./chat-tab-materials";
import styles from "./chat-tabs.module.css";

const FormaView = lazy(() => import("./forma/forma-view"));
type AgentPage = { id: string; generation: number; origin: string };
type Desktop = Window & {
  kosmoraStarsBrowser?: {
    agentPages?: () => Promise<{ status: string; pages?: AgentPage[] }>;
    preview?: (target?: AgentPage) => Promise<{
      status: string;
      excerpt?: string;
      origin?: string;
      agentOpened?: boolean;
    }>;
  };
  kosmoraDesktopForma?: FormaBridge;
};
type Props = {
  messages: readonly TabMessage[];
  files: ChatAttachment[];
  project?: string | null;
  chat?: string | null;
  busy: boolean;
  apply: (
    file: ChatAttachment | undefined,
    text: string,
    name: string
  ) => Extract<ChatAttachment, { content: string }> | null;
};
type Entry = { item: Material; edit?: string };
const icons: Record<Material["kind"], IconName> = {
  text: "documents",
  image: "images",
  model: "forma",
  media: "video",
  page: "sites"
};
const modified = ({ item, edit }: Entry) =>
  item.kind === "text" && edit !== undefined && edit !== item.text;

function Player({ file }: { file: File }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current!;
    const url = URL.createObjectURL(file);
    video.src = url;
    return () => {
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return <video ref={ref} controls playsInline aria-label={file.name} />;
}

function WebPage({ item }: { item: Extract<Material, { kind: "page" }> }) {
  const [show, setShow] = useState(false);
  if (item.excerpt)
    return (
      <article className={styles.snapshot}>
        <strong>{item.name}</strong>
        <p>{item.excerpt}</p>
      </article>
    );
  return (
    <>
      <div className={styles.address}>
        <WorkspaceIcon name="link" />
        <a href={item.url} target="_blank" rel="noopener noreferrer">
          {item.url}
        </a>
      </div>
      {show ? (
        <>
          <iframe sandbox="" referrerPolicy="no-referrer" title={item.name} src={item.url} />
          <p className={styles.hint}>
            Если сайт запрещает просмотр внутри приложений, откройте ссылку выше.
          </p>
        </>
      ) : (
        <div className={styles.empty}>
          <WorkspaceIcon name="sites" />
          <h3>{item.note}</h3>
          <p>
            Это ссылка из ответа. При просмотре браузер обратится к сайту. Скрипты и формы
            отключены.
          </p>
          <button className={styles.primary} onClick={() => setShow(true)}>
            Показать страницу
          </button>
        </div>
      )}
    </>
  );
}

function Frame({ children, full, hide }: { children: ReactNode; full: boolean; hide: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [small, setSmall] = useState(() => matchMedia("(max-width: 1159px)").matches);
  const modal = small || full;
  useEffect(() => {
    const m = matchMedia("(max-width: 1159px)");
    const sync = () => setSmall(m.matches);
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    const dialog = ref.current!;
    if (modal) dialog.showModal();
    else dialog.show();
    dialog.focus();
    return () => dialog.close();
  }, [modal]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label="Вкладки чата"
      className={styles.dock}
      data-wide={full || undefined}
      onCancel={(e) => {
        e.preventDefault();
        hide();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          hide();
        }
      }}
    >
      {children}
    </dialog>
  );
}
function icon(name: IconName, title: string, action: () => void) {
  return (
    <button type="button" className={styles.icon} aria-label={title} title={title} onClick={action}>
      <WorkspaceIcon name={name} />
    </button>
  );
}

export function ChatTabs({ messages, files, project, chat, busy, apply }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [tabs, setTabs] = useState<Entry[]>([]);
  const [active, select] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [pages, setPages] = useState<AgentPage[]>([]);
  const [query, filter] = useState("");
  const current = tabs.find((t) => t.item.id === active);
  const item = current?.item;
  const dirty = tabs.some(modified);
  const title = open ? "Скрыть вкладки" : "Показать вкладки";
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const hide = () => {
    setOpen(false);
    setWide(false);
    returnFocus.current = true;
  };
  const choose = (id: string | null) => {
    select(id);
    setNote("");
    filter("");
  };
  function add(m: Material) {
    if (!tabs.some((t) => t.item.id === m.id) && tabs.length >= 16) {
      setNote("Открыто 16 вкладок. Закройте одну, чтобы добавить другую.");
      return;
    }
    setTabs((list) => (list.some((t) => t.item.id === m.id) ? list : [...list, { item: m }]));
    choose(m.id);
  }
  function close(entry: Entry) {
    if (modified(entry) && !window.confirm("Закрыть вкладку и потерять несохранённые изменения?"))
      return;
    const remaining = tabs.filter((t) => t !== entry);
    setTabs(remaining);
    if (entry === current) choose(remaining.at(-1)?.item.id ?? null);
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (open)
      document
        .getElementById("kosmora-current-tab")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [open, active]);
  async function load(work: () => Promise<Material>) {
    setNote("");
    setPending(true);
    try {
      add(await work());
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Не удалось открыть материал.");
    } finally {
      setPending(false);
    }
  }
  async function refreshPages() {
    setPending(true);
    setPages([]);
    setNote("");
    try {
      const result = await (window as Desktop).kosmoraStarsBrowser!.agentPages!();
      if (result.status === "ready" && result.pages) setPages(result.pages);
      else
        setNote(
          result.status === "empty"
            ? "У агента нет открытых страниц."
            : result.status === "busy"
              ? "Дождитесь завершения работы в браузере."
              : "Показ вкладок отменён или недоступен."
        );
    } catch {
      setNote("Не удалось получить вкладки агента.");
    } finally {
      setPending(false);
    }
  }
  async function preview(target?: AgentPage): Promise<Material> {
    const reply = await (window as Desktop).kosmoraStarsBrowser!.preview!(target);
    if (target && ["changed", "empty"].includes(reply.status)) {
      setPages([]);
      throw Error("Вкладка изменилась. Обновите список страниц агента.");
    }
    if (reply.status !== "ready" || !reply.excerpt || !reply.origin)
      throw Error(
        reply.status === "empty"
          ? "В браузере нет загруженных страниц."
          : reply.status === "busy"
            ? "Дождитесь завершения работы в браузере."
            : reply.status === "challenge"
              ? "Сайт ожидает вашего участия в браузере."
              : "Передача страницы отменена или недоступна."
      );
    return {
      id: crypto.randomUUID(),
      kind: "page",
      url: reply.origin,
      name: reply.origin,
      excerpt: reply.excerpt,
      note: reply.agentOpened ? "Вкладка агента · снимок" : "Из браузера · снимок"
    };
  }
  async function model(): Promise<Material> {
    const scope = project ? "games:" + project : "conversation:" + chat;
    const reply = await (window as Desktop).kosmoraDesktopForma!.request({
      action: "history",
      scope
    });
    const record = reply.ok && reply.records?.at(-1);
    const glb = record && record.files.find((f) => f.name === "model.glb");
    if (!record || !glb) throw Error("Нет доступной модели. Откройте файл GLB с устройства.");
    const fallback = record.files.find((f) => f.name === "model.png")?.data;
    return {
      id: "model:" + record.id,
      name: "Модель Forma",
      note: project ? "Из проекта" : "Из чата",
      kind: "model",
      data: glb.data,
      ...(fallback ? { fallback } : {})
    };
  }
  const listing = open && !item;
  const materials = useMemo(
    () => (listing ? chatMaterials(messages, files) : []),
    [listing, messages, files]
  );
  const available = materials.filter((m) =>
    (m.name + " " + m.note).toLowerCase().includes(query.trim().toLowerCase())
  );
  const copyName = item?.name.replace(/[\\/:*?"<>|\p{C}]/gu, "_").slice(-130) || "Заметка.txt";
  const text = item?.kind === "text" ? (current?.edit ?? item.text) : "";
  return (
    <>
      <button
        type="button"
        ref={trigger}
        title={title}
        aria-label={title}
        aria-expanded={open}
        className={styles.trigger}
        onClick={() => (open ? hide() : setOpen(true))}
      >
        <WorkspaceIcon name="tabs" />
        {tabs.length > 0 && <span>{tabs.length}</span>}
      </button>
      {open &&
        createPortal(
          <Frame full={wide} hide={hide}>
            <div className={styles.head}>
              <h2>Вкладки</h2>
              {item && icon("plus", "Открыть материал", () => choose(null))}
              <span className={styles.desktop}>
                {icon(
                  wide ? "shrink" : "expand",
                  wide ? "Вернуть боковую панель" : "Развернуть вкладки",
                  () => setWide(!wide)
                )}
              </span>
              {icon("close", "Свернуть панель", hide)}
            </div>
            {!!tabs.length && (
              <div className={styles.strip} role="group" aria-label="Открытые вкладки">
                {tabs.map((t) => (
                  <div
                    key={t.item.id}
                    className={styles.tab}
                    data-active={current === t || undefined}
                    id={t === current ? "kosmora-current-tab" : undefined}
                  >
                    <button
                      type="button"
                      aria-pressed={t === current}
                      title={t.item.name}
                      onClick={() => choose(t.item.id)}
                    >
                      <WorkspaceIcon name={icons[t.item.kind]} />
                      <span>{t.item.name}</span>
                      {modified(t) && " •"}
                    </button>
                    {icon("close", "Закрыть " + t.item.name, () => close(t))}
                  </div>
                ))}
              </div>
            )}
            {(pending || note) && (
              <div className={styles.notice} role="status">
                {pending ? "Открываю…" : note}
              </div>
            )}
            {!item ? (
              <div className={styles.list}>
                <input
                  hidden
                  ref={input}
                  type="file"
                  aria-label="Открыть локальный файл"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void load(() => localMaterial(file));
                  }}
                />
                <div className={styles.commands}>
                  <button disabled={pending} onClick={() => input.current?.click()}>
                    <WorkspaceIcon name="files" />
                    Открыть файл
                  </button>
                  <button
                    disabled={pending}
                    onClick={() =>
                      add({
                        id: crypto.randomUUID(),
                        kind: "text",
                        text: "",
                        name: "Заметка " + (tabs.length + 1) + ".txt",
                        note: "Новый файл"
                      })
                    }
                  >
                    <WorkspaceIcon name="edit" />
                    Новая заметка
                  </button>
                  {(window as Desktop).kosmoraStarsBrowser?.agentPages && (
                    <button disabled={pending} onClick={() => void refreshPages()}>
                      <WorkspaceIcon name="tabs" />
                      {pages.length ? "Обновить вкладки" : "Вкладки агента"}
                    </button>
                  )}
                  {(window as Desktop).kosmoraStarsBrowser?.preview && (
                    <button disabled={pending} onClick={() => void load(preview)}>
                      <WorkspaceIcon name="sites" />
                      Из браузера
                    </button>
                  )}
                  {(project || chat) && (window as Desktop).kosmoraDesktopForma?.request && (
                    <button disabled={pending} onClick={() => void load(model)}>
                      <WorkspaceIcon name="forma" />
                      Из Forma
                    </button>
                  )}
                </div>
                {pages.length > 0 && (
                  <>
                    <h3>Открыто агентом в браузере</h3>
                    {pages.map((p, i) => (
                      <button
                        type="button"
                        className={styles.row}
                        key={p.id}
                        disabled={pending}
                        onClick={() => void load(() => preview(p))}
                      >
                        <WorkspaceIcon name="sites" />
                        <span>
                          {p.origin}
                          <small>Вкладка {i + 1} · показать фрагмент</small>
                        </span>
                        <WorkspaceIcon name="arrow" />
                      </button>
                    ))}
                  </>
                )}
                <h3>Материалы чата</h3>
                {(available.length > 5 || query) && (
                  <input
                    type="search"
                    aria-label="Поиск по материалам"
                    placeholder="Поиск"
                    value={query}
                    onChange={(e) => filter(e.target.value)}
                  />
                )}
                {available.map((m) => (
                  <button type="button" key={m.id} className={styles.row} onClick={() => add(m)}>
                    <WorkspaceIcon name={icons[m.kind]} />
                    <span>
                      {m.name}
                      <small>{m.note}</small>
                    </span>
                    <WorkspaceIcon name="arrow" />
                  </button>
                ))}
                {!available.length && (
                  <div className={styles.empty}>
                    <WorkspaceIcon name="tabs" />
                    <h3>{query ? "Ничего не найдено" : "Пока нет материалов"}</h3>
                    <p>
                      {query
                        ? "Попробуйте другое название."
                        : "Здесь появятся вложения, ответы, код и ссылки. Можно открыть файл с устройства, в том числе 3D-модель GLB."}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className={styles.content} key={item.id}>
                <div className={styles.meta}>
                  <span>{item.note}</span>
                  {item.kind === "text" && (
                    <>
                      <button
                        disabled={
                          busy ||
                          pending ||
                          !text ||
                          (item.draft &&
                            (!files.includes(item.draft) || text === item.draft.content))
                        }
                        onClick={() => {
                          const ok = apply(
                            item.draft,
                            text,
                            isChatTextFilename(copyName) ? copyName : copyName + ".txt"
                          );
                          if (ok) {
                            const id = draftId(ok);
                            select(id);
                            setTabs((list) =>
                              list.map((t) =>
                                t === current
                                  ? {
                                      item: {
                                        ...item,
                                        name: ok.name,
                                        note: "Вложение черновика",
                                        id,
                                        text,
                                        draft: ok
                                      }
                                    }
                                  : t
                              )
                            );
                          }
                          setNote(
                            ok
                              ? item.draft
                                ? "Вложение обновлено в черновике."
                                : "Копия добавлена в черновик."
                              : "Проверьте ограничения вложений. До 4 файлов, до 8 000 символов в каждом и 24 КБ в сумме."
                          );
                        }}
                      >
                        {item.draft ? "В черновик" : "Прикрепить"}
                      </button>
                      <button
                        disabled={!text}
                        className={styles.primary}
                        onClick={() => downloadText(text, copyName)}
                      >
                        <WorkspaceIcon name="download" />
                        Скачать
                      </button>
                    </>
                  )}
                </div>
                {item.kind === "text" ? (
                  <>
                    <textarea
                      aria-label={"Редактор " + item.name}
                      value={text}
                      spellCheck={false}
                      onChange={(e) => {
                        setNote("");
                        setTabs(
                          tabs.map((t) => (t === current ? { item, edit: e.target.value } : t))
                        );
                      }}
                    />
                    <p className={styles.hint}>
                      Правки хранятся во вкладке до смены чата. Скачайте копию перед выходом.
                    </p>
                  </>
                ) : item.kind === "image" ? (
                  <img src={item.src} alt={item.name} />
                ) : item.kind === "media" ? (
                  <Player file={item.file} />
                ) : item.kind === "page" ? (
                  <WebPage item={item} />
                ) : (
                  <Suspense fallback={<p role="status">Загружаю 3D…</p>}>
                    <FormaView data={item.data} fallback={item.fallback} playback />
                  </Suspense>
                )}
              </div>
            )}
          </Frame>,
          document.body
        )}
    </>
  );
}
