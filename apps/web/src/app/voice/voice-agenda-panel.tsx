"use client";
import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from "react";
import {
  agendaCommand,
  empty,
  restoreAgenda,
  stopwatch,
  type Agenda,
  type Entry
} from "./voice-agenda";
import { blankBook, restoreBook, type Book } from "./voice-tools";
import { useFollowup, WorkAlert } from "./voice-followup-panel";
import styles from "./voice-assistant.module.css";

const Context = createContext<null | {
  followup: ReturnType<typeof useFollowup> | null;
  book: Book;
  writeBook: (next: Book) => boolean;
  data: Agenda;
  save: (a: Agenda) => boolean;
  persist: boolean;
}>(null);
export function useVoiceBook() {
  return useContext(Context);
}
export function useAgendaCommand() {
  const context = useContext(Context);
  return (raw: string, name: string) => {
    if (!context) return null;
    const result = agendaCommand(raw, name, context.data, Date.now());
    if (!result) return null;
    if (result.next !== context.data && !context.save(result.next))
      return result.answer + " Только в текущем сеансе.";
    return result.answer;
  };
}
export function VoiceAgenda({
  owner,
  open,
  children
}: {
  owner: string | null;
  open: boolean;
  children: ReactNode;
}) {
  const followup = useFollowup(owner, open);
  const key = owner ? "kosmora:agenda.v1:" + owner : null;
  const bookKey = owner ? "kosmora:voice-book.v1:" + owner : null;
  const [book, setBook] = useState<Book>(blankBook);
  useEffect(() => {
    if (!bookKey) return;
    try {
      setBook(restoreBook(localStorage.getItem(bookKey)));
    } catch {
      return;
    }
    function sync(e: StorageEvent) {
      if (e.key === bookKey || e.key === null) setBook(restoreBook(e.newValue));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [bookKey]);
  function writeBook(next: Book) {
    setBook(next);
    if (!bookKey) return false;
    try {
      localStorage.setItem(bookKey, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }
  const [data, setData] = useState<Agenda>(empty);
  const [persist, setPersist] = useState(false);
  const [now, setNow] = useState(0);
  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (!key) return;
    try {
      setData(restoreAgenda(localStorage.getItem(key)));
      setPersist(true);
    } catch {
      return;
    }
    function sync(e: StorageEvent) {
      if (e.key === key || e.key === null) setData(restoreAgenda(e.newValue));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  function save(a: Agenda) {
    setData(a);
    if (key)
      try {
        localStorage.setItem(key, JSON.stringify(a));
        setPersist(true);
        return true;
      } catch {
        setPersist(false);
      }
    return false;
  }
  useEffect(() => {
    if (!data.entries.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function check() {
      clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const next = data.entries.find((e) => e.due > current);
      if (next) timer = setTimeout(check, Math.min(60000, next.due - current + 10));
    }
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [data.entries]);
  const due = data.entries.filter((e) => e.due <= now);
  useEffect(() => {
    for (const entry of due) {
      const id = JSON.stringify(entry);
      if (announced.current.has(id)) continue;
      announced.current.add(id);
      if (Date.now() - entry.due < 60000 && typeof AudioContext !== "undefined") {
        try {
          const audio = new AudioContext();
          const tone = audio.createOscillator(),
            gain = audio.createGain();
          tone.connect(gain);
          gain.connect(audio.destination);
          gain.gain.value = 0.08;
          gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 1);
          tone.frequency.value = 740;
          tone.start();
          tone.stop(audio.currentTime + 1);
          setTimeout(() => void audio.close().catch(() => {}), 1400);
        } catch {
          /* visual alert remains available */
        }
      }
      if (
        document.hidden &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification("Kosmora", {
            body: "Сработал будильник или напоминание.",
            tag: "kosmora-agenda"
          });
        } catch {
          /* stays visible in app */
        }
      }
    }
  }, [due]);
  return (
    <Context.Provider
      value={{ data, save, persist, book, writeBook, followup: owner ? followup : null }}
    >
      {!open && !due.length && <WorkAlert state={followup} />}
      {!open && due.length > 0 && (
        <section className={styles.agendaAlert} role="alert">
          <EntryRow item={due[0]!} due />
        </section>
      )}
      {children}
    </Context.Provider>
  );
}

function EntryRow({ item, due }: { item: Entry; due: boolean }) {
  const ctx = useContext(Context)!;
  function update(delay: number) {
    const entries = ctx.data.entries.filter((e) => e !== item);
    if (delay) entries.push({ ...item, due: Date.now() + delay });
    ctx.save({ ...ctx.data, entries: entries.sort((a, b) => a.due - b.due) });
  }
  return (
    <div>
      <strong>{item.label}</strong> · {new Date(item.due).toLocaleString("ru-RU")}
      <div className={styles.actions}>
        {due && (
          <button type="button" onClick={() => update(300000)}>
            Ещё 5 минут
          </button>
        )}
        <button type="button" onClick={() => update(0)}>
          {due ? "Готово" : item.kind === "timer" ? "Отменить таймер" : "Отменить"}
        </button>
      </div>
    </div>
  );
}

export function AgendaPanel() {
  const ctx = useContext(Context);
  const [now, setNow] = useState(() => Date.now());
  const running = ctx?.data.started != null;
  const hasEntries = !!ctx?.data.entries.length;
  useEffect(() => {
    if (!running && !hasEntries) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running, hasEntries]);
  if (!ctx) return null;
  const { data, save } = ctx;
  const watch = running || data.elapsed > 0;
  if (!watch && !hasEntries) return null;
  return (
    <section className={styles.activation} aria-label="Напоминания и секундомер">
      {watch && (
        <div>
          Секундомер · {stopwatch(data, now)}
          <div className={styles.actions}>
            {["Останови секундомер", "Продолжи секундомер", "Сбрось секундомер"]
              .filter((_, i) => i === 2 || i === (running ? 0 : 1))
              .map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => save(agendaCommand(label, "", data, Date.now())!.next)}
                >
                  {label.split(" ")[0]}
                </button>
              ))}
          </div>
        </div>
      )}
      {data.entries.map((item, i) => (
        <div key={i} role={item.due <= now ? "alert" : undefined}>
          <EntryRow item={item} due={item.due <= now} />
        </div>
      ))}
      <small>
        {ctx.persist ? "Записи сохраняются на устройстве." : "Только в текущем сеансе."} При
        закрытом приложении пропущенные напоминания появятся при следующем запуске.
      </small>
    </section>
  );
}
