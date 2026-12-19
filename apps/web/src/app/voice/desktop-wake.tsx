"use client";
import { useEffect, useState } from "react";
import { answerLocal } from "./local-commands";
import styles from "./voice-assistant.module.css";

type WakeBridge = {
  set: (name: string | null) => Promise<string>;
  subscribe: (fn: (status: string) => void) => () => void;
};
export function useDesktopWake() {
  const [bridge, setBridge] = useState<WakeBridge>();
  useEffect(() => setBridge((window as Window & { kosmoraWake?: WakeBridge }).kosmoraWake), []);
  return bridge;
}
export function DesktopWake({
  bridge,
  name,
  dirty
}: {
  bridge: WakeBridge;
  name: string;
  dirty: boolean;
}) {
  const [state, setState] = useState("off");
  const [message, setMessage] = useState("");
  const active = ["pending", "starting", "ready"].includes(state);
  useEffect(() => {
    const unsubscribe = bridge.subscribe((status) => {
      setState(status);
      if (status === "clock" || status === "date")
        setMessage(answerLocal({ kind: status }, Date.now(), null).answer);
      else if (status === "wake") setMessage("Я здесь. Микрофон выключен.");
      else if (status === "error")
        setMessage("Проверьте микрофон, языковую модель и поддержку имени.");
      else if (status === "off") setMessage("Микрофон выключен.");
    });
    return () => {
      unsubscribe();
      void bridge.set(null).catch(() => {});
    };
  }, [bridge, name]);
  async function toggle() {
    setMessage("");
    setState("pending");
    try {
      const status = await bridge.set(active ? null : name);
      setState((old) => (old === "pending" ? status : old));
      if (status === "unavailable")
        setMessage("Проверьте установку локального модуля и включите значок Kosmora в трее.");
    } catch {
      setState("error");
      setMessage("Связь с приложением потеряна. Проверьте микрофон в трее.");
    }
  }
  const russian = /^[а-яё]+(?:[ -][а-яё]+){0,2}$/iu.test(name);
  return (
    <>
      <small>
        Windows · Локально до первого обращения или 30 минут, даже в свёрнутом окне. Скажите «{name}
        , который час?» или «{name}, какое сегодня число?».
      </small>
      {!russian && <small>Для локального режима выберите имя на русском.</small>}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={state === "pending" || (!active && (dirty || !russian))}
          onClick={() => void toggle()}
        >
          {active ? "Отключить ожидание" : "Ждать в фоне"}
        </button>
      </div>
      <p role="status">
        {state === "ready" ? "Микрофон включён · " + name : active ? "Подключение…" : message}
      </p>
    </>
  );
}
