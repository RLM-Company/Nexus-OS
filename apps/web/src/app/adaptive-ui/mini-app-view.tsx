"use client";
import { useEffect, useRef, useState } from "react";
import {
  applyAppEvent,
  parseMiniApp,
  parseAppState,
  type AppState,
  type AdaptiveWidget,
  type MiniApp
} from "@cosmora/contracts";
import { createMiniAppFrame, miniAppView } from "./app-frame";
const token = () => crypto.randomUUID().replaceAll("-", "");
export function MiniAppView({
  widget,
  onSave
}: {
  widget: AdaptiveWidget;
  onSave?: (widget: AdaptiveWidget) => Promise<void>;
}) {
  if (!widget.app) return <p>Приложение недоступно.</p>;
  return (
    <AppSession
      key={JSON.stringify(widget.app)}
      app={widget.app}
      widget={widget}
      {...(onSave ? { onSave } : {})}
    />
  );
}
function AppSession({
  app,
  widget,
  onSave
}: {
  app: MiniApp;
  widget: AdaptiveWidget;
  onSave?: (widget: AdaptiveWidget) => Promise<void>;
}) {
  const initial = parseAppState(widget.app_state ?? app.initial, app.initial) ?? app.initial;
  const state = useRef<AppState>(initial);
  const persisted = useRef(JSON.stringify(initial));
  const pendingSave = useRef<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [session, setSession] = useState<{ channel: string; document: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [source, setSource] = useState(() => JSON.stringify(app, null, 2));
  const [sourceOpen, setSourceOpen] = useState(false);
  const incoming = JSON.stringify(initial);
  useEffect(() => {
    // External edits (another device, undo) invalidate an open session rather
    // than allowing a stale snapshot to replace newer stored state.
    if (incoming === pendingSave.current) {
      persisted.current = incoming;
      return;
    }
    if (incoming !== persisted.current) {
      persisted.current = incoming;
      state.current = JSON.parse(incoming) as AppState;
      setSession(null);
      setDirty(false);
      setNotice("Состояние изменилось на сервере. Запустите приложение снова.");
    }
  }, [incoming]);
  useEffect(() => {
    if (!session) return;
    const channel = session.channel;
    const push = () =>
      frame.current?.contentWindow?.postMessage(
        { channel, type: "view", view: miniAppView(app, state.current) },
        "*"
      );
    const onMessage = (e: MessageEvent<unknown>) => {
      if (
        e.origin !== "null" ||
        e.source !== frame.current?.contentWindow ||
        !e.data ||
        typeof e.data !== "object"
      )
        return;
      const message = e.data as { channel?: unknown; event?: unknown };
      if (message.channel !== channel) return;
      const next = applyAppEvent(app, state.current, message.event);
      if (!next) {
        setNotice("Недопустимое значение или действие.");
        push();
        return;
      }
      state.current = next;
      setDirty(JSON.stringify(next) !== persisted.current);
      setNotice("");
      push();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [session, app]);
  const start = () => {
    const channel = token();
    setNotice("");
    setSession({
      channel,
      document: createMiniAppFrame(miniAppView(app, state.current), channel, token())
    });
  };
  const save = async () => {
    if (!onSave || busy) return;
    const snapshot = { ...state.current };
    const value = JSON.stringify(snapshot);
    pendingSave.current = value;
    setBusy(true);
    setNotice("");
    try {
      // Only a host-side click can write account state. The frame has no save
      // or arbitrary message command, and cannot choose an account or endpoint.
      await onSave({ ...widget, app, app_state: snapshot });
      persisted.current = value;
      setDirty(JSON.stringify(state.current) !== value);
      setNotice("Состояние сохранено.");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Состояние не сохранено.");
    } finally {
      pendingSave.current = null;
      setBusy(false);
    }
  };
  const installSource = async () => {
    if (!onSave || busy) return;
    let next: MiniApp | null = null;
    try {
      if (source.length <= 24000) next = parseMiniApp(JSON.parse(source) as unknown);
    } catch {
      /* invalid source */
    }
    if (!next) {
      setNotice("Некорректная схема приложения.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      await onSave({ ...widget, app: next, app_state: next.initial });
      setSession(null);
      setSourceOpen(false);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Приложение не изменено.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="adaptive-app">
      <div className="adaptive-controls">
        <button type="button" onClick={() => (session ? setSession(null) : start())}>
          {session ? "Остановить" : "Запустить приложение"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            state.current = { ...app.initial };
            setDirty(JSON.stringify(state.current) !== persisted.current);
            setSession(null);
            setNotice("Сброшено локально.");
          }}
        >
          Сбросить состояние
        </button>
        {onSave && (
          <button type="button" disabled={!dirty || busy} onClick={() => void save()}>
            Сохранить состояние
          </button>
        )}
        {onSave && (
          <button type="button" onClick={() => setSourceOpen((v) => !v)}>
            {sourceOpen ? "Закрыть схему" : "Редактировать схему"}
          </button>
        )}
      </div>
      {session && (
        <iframe
          key={session.channel}
          ref={frame}
          title={widget.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={session.document}
          className="adaptive-app-frame"
        />
      )}
      {sourceOpen && onSave && (
        <div className="adaptive-app-source">
          <label>
            JSON программы
            <textarea
              value={source}
              maxLength={24000}
              onChange={(event) => setSource(event.target.value)}
              spellCheck={false}
            />
          </label>
          <small>
            Применение новой схемы сбрасывает состояние приложения. Изменение можно отменить в
            настройках профиля.
          </small>
          <button type="button" disabled={busy} onClick={() => void installSource()}>
            Проверить и применить схему
          </button>
        </div>
      )}
      <small>
        Изолированный интерфейс · без сети и вызовов ИИ.
        {onSave ? " Сохранение по кнопке." : " Предпросмотр без сохранения."}
      </small>
      {dirty && <small>Есть несохранённые изменения</small>}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
