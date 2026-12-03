"use client";

import { useEffect, useRef, useState } from "react";
import { WorkspaceIcon } from "../workspace-icons";
import {
  abortRecognition,
  browserRecognition,
  recognitionNotice,
  type Recognition
} from "./browser-recognition";
import styles from "./voice.module.css";
import { recognitionLanguage } from "./voice-settings";
import { stopBrowserSpeech } from "./browser-playback";

type Session = {
  recognition: Recognition;
  started: boolean;
  stopping: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export function VoiceComposer({
  onInsert,
  disabled = false
}: {
  onInsert: (text: string) => void;
  disabled?: boolean;
}) {
  const [phase, setPhase] = useState<"permission" | "listening" | "stopping" | "idle">("idle");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const session = useRef<Session | null>(null);
  const recording = phase !== "idle";

  useEffect(() => {
    const devices = navigator.mediaDevices;
    const deviceChanged = () => {
      const active = session.current;
      if (active)
        finish(
          active,
          "Аудиоустройства изменились. Микрофон остановлен. Добавленный текст сохранён.",
          true,
          true
        );
    };
    devices?.addEventListener?.("devicechange", deviceChanged);
    return () => {
      devices?.removeEventListener?.("devicechange", deviceChanged);
      const active = session.current;
      session.current = null;
      if (active) {
        clearTimeout(active.timer);
        if (active.started) abortRecognition(active.recognition);
      }
    };
  }, []);

  function finish(active: Session, message: string, retry = false, abort = false) {
    if (session.current !== active) return;
    session.current = null;
    clearTimeout(active.timer);
    if (abort && active.started) abortRecognition(active.recognition);
    setPhase("idle");
    setFailed(retry);
    setNotice(message);
  }

  function cancel() {
    if (session.current)
      finish(session.current, "Диктовка отменена. Добавленный текст сохранён.", false, true);
  }

  async function start() {
    if (session.current || disabled) return;
    const Constructor = browserRecognition();
    if (!Constructor || !navigator.mediaDevices?.getUserMedia) {
      setNotice("Диктовка недоступна в этой оболочке. Откройте Kosmora в Chrome или Edge.");
      setFailed(true);
      return;
    }
    const recognition = new Constructor();
    const active: Session = { recognition, started: false, stopping: false };
    session.current = active;
    setPhase("permission");
    setFailed(false);
    setNotice("Ожидаю разрешения на доступ к микрофону…");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      if (session.current !== active) return;
      recognition.lang = recognitionLanguage();
      recognition.continuous = true;
      recognition.interimResults = false;
      const inserted = new Set<number>();
      recognition.onresult = ({ resultIndex, results }) => {
        if (session.current !== active) return;
        const fragments: string[] = [];
        for (let index = resultIndex; index < results.length; index++) {
          const result = results[index];
          const text = result?.[0]?.transcript?.trim();
          if (!text || result?.isFinal === false || inserted.has(index)) continue;
          inserted.add(index);
          fragments.push(text);
        }
        if (fragments.length) onInsert(fragments.join(" "));
      };
      recognition.onerror = ({ error }) => finish(active, recognitionNotice(error), true, true);
      recognition.onend = () =>
        finish(
          active,
          active.stopping
            ? "Диктовка остановлена."
            : inserted.size
              ? "Текст добавлен в черновик."
              : recognitionNotice("no-speech"),
          !active.stopping && !inserted.size
        );
      active.started = true;
      setPhase("listening");
      setNotice("Слушаю…");
      stopBrowserSpeech();
      recognition.start();
    } catch (error) {
      finish(
        active,
        recognitionNotice(error instanceof DOMException ? error.name : ""),
        true,
        true
      );
    }
  }

  function stop() {
    const active = session.current;
    if (!active?.started || active.stopping) return;
    active.stopping = true;
    setPhase("stopping");
    setNotice("Завершаю распознавание…");
    active.timer = setTimeout(
      () =>
        finish(
          active,
          "Распознавание прервалось при остановке. Добавленный текст сохранён.",
          true,
          true
        ),
      3000
    );
    try {
      active.recognition.stop();
    } catch {
      finish(active, recognitionNotice("aborted"), true, true);
    }
  }

  return (
    <details
      className={styles.voiceMenu}
      data-active={recording || undefined}
      onToggle={(event) => {
        if (!event.currentTarget.open) cancel();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        cancel();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      <summary aria-label="Голосовой ввод" title="Голосовой ввод">
        <WorkspaceIcon name="microphone" />
        {recording && <span className={styles.recordingDot} aria-hidden="true" />}
      </summary>
      <div className={styles.voice} data-voice-panel>
        <strong>Голосовой ввод</strong>
        <div className={styles.row}>
          {(phase === "listening" || phase === "stopping") && (
            <button type="button" disabled={phase === "stopping"} onClick={stop}>
              Остановить диктовку
            </button>
          )}
          {recording ? (
            <button type="button" onClick={cancel}>
              Отменить диктовку
            </button>
          ) : (
            <button type="button" disabled={disabled} onClick={() => void start()}>
              {failed ? "Повторить диктовку" : "Диктовать в браузере"}
            </button>
          )}
        </div>
        {notice && <small role="status">{notice}</small>}
      </div>
    </details>
  );
}
