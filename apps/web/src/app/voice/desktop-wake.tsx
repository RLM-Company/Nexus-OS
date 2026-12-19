"use client";
import { useEffect, useState, useEffectEvent } from "react";
import type { LocalCommand } from "./local-commands";
import styles from "./voice-assistant.module.css";

export type DialogEvent =
  { kind: "text"; text: string } | { kind: "ready" | "error" | "timeout" | "off" | "interrupt" };
type WakeBridge = {
  dialog?: (action: "start" | "listen" | "interrupt" | "pause" | "close") => Promise<boolean>;
  onDialog?: (cb: (event: DialogEvent) => void) => () => void;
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
  dirty,
  onCommand,
  disabled
}: {
  bridge: WakeBridge;
  name: string;
  dirty: boolean;
  disabled: boolean;
  onCommand: (command: LocalCommand) => void;
}) {
  const [state, setState] = useState("off");
  const [message, setMessage] = useState("");
  const active = ["pending", "starting", "ready", "prompt"].includes(state);
  const respond = useEffectEvent((command: LocalCommand) => onCommand(command));
  useEffect(() => {
    const unsubscribe = bridge.subscribe((status) => {
      setState(status);
      if (
        status === "clock" ||
        status === "date" ||
        status === "remaining" ||
        status === "cancel" ||
        status === "help"
      )
        respond({ kind: status });
      else if (/^timer-(60|120|300|600|900|1800|3600)$/.test(status))
        respond({ kind: "start", seconds: Number(status.slice(6)) });
      else if (status === "timeout") setMessage("Не услышал команду. Микрофон выключен.");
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
        Windows · Локально до одной команды или 30 минут, даже в свёрнутом окне. Скажите «{name},
        который час?» или «{name}, таймер на пять минут». Можно назвать имя и сказать команду в
        течение 8 секунд.
      </small>
      {!russian && <small>Для локального режима выберите имя на русском.</small>}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={state === "pending" || (!active && (disabled || dirty || !russian))}
          onClick={() => void toggle()}
        >
          {active ? "Отключить ожидание" : "Ждать в фоне"}
        </button>
      </div>
      <p role="status">
        {state === "prompt"
          ? "Слушаю команду · до 8 секунд"
          : state === "ready"
            ? "Микрофон включён · " + name
            : active
              ? "Подключение…"
              : message}
      </p>
    </>
  );
}
