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
import { recognizeVoiceIntent } from "./voice-intents-core";
import { stopVoicePlayback } from "./browser-playback";

type Session = {
  recognition: Recognition;
  started: boolean;
  finishMode?: "pause" | "stop";
  timer?: ReturnType<typeof setTimeout>;
};

export function VoiceComposer({
  onInsert,
  onCancelWork,
  disabled = false
}: (
  | { onInsert: (text: string) => void; onCancelWork?: never }
  | { onInsert?: never; onCancelWork: () => void }
) & { disabled?: boolean }) {
  const [phase, setPhase] = useState<"permission" | "listening" | "finishing" | "paused" | "idle">(
    "idle"
  );
  const [interim, setInterim] = useState("");
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const session = useRef<Session | null>(null);
  const label = onCancelWork ? "Голосовая отмена" : "Голосовой ввод";
  const recording = phase === "listening" || phase === "finishing";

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

  function finish(
    active: Session,
    message: string,
    retry = false,
    abort = false,
    nextPhase: "paused" | "idle" = "idle"
  ) {
    if (session.current !== active) return;
    session.current = null;
    clearTimeout(active.timer);
    if (abort && active.started) abortRecognition(active.recognition);
    setInterim("");
    setPhase(nextPhase);
    setFailed(retry);
    setNotice(message);
  }

  useEffect(() => {
    if (disabled && session.current)
      finish(session.current, "Диктовка завершена. Добавленный текст сохранён.", false, true);
  }, [disabled]);

  function cancel() {
    if (session.current)
      finish(session.current, "Диктовка отменена. Добавленный текст сохранён.", false, true);
    else if (phase === "paused") {
      setPhase("idle");
      setNotice("Диктовка завершена. Добавленный текст сохранён.");
    }
  }

  async function start() {
    if (session.current || disabled) return;
    const Constructor = browserRecognition();
    if (!Constructor || !navigator.mediaDevices?.getUserMedia) {
      setNotice("Диктовка недоступна в этой оболочке. Откройте Kosmora в Chrome или Edge.");
      setFailed(true);
      return;
    }
    let recognition: Recognition;
    try {
      recognition = new Constructor();
    } catch {
      setNotice(recognitionNotice(""));
      setFailed(true);
      return;
    }
    const active: Session = { recognition, started: false };
    session.current = active;
    setPhase("permission");
    setFailed(false);
    setNotice("Ожидаю разрешения на доступ к микрофону…");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      if (session.current !== active) return;
      recognition.lang = recognitionLanguage();
      recognition.continuous = !onCancelWork;
      recognition.interimResults = true;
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
        if (fragments.length) {
          const text = fragments.join(" ");
          if (onCancelWork) {
            const result = recognizeVoiceIntent(text);
            if (result.matched && result.intent.kind === "stop_task") {
              finish(active, "Команда «стоп» распознана.", false, true);
              onCancelWork();
            } else {
              finish(active, "Скажите «стоп», чтобы отменить текущую работу.", true, true);
            }
            return;
          }
          onInsert?.(text);
        }
        const preview: string[] = [];
        for (let index = 0; index < results.length; index++) {
          const result = results[index];
          const text = result?.[0]?.transcript?.trim();
          if (text && result?.isFinal === false) preview.push(text);
        }
        setInterim(preview.join(" "));
      };
      recognition.onerror = ({ error }) => finish(active, recognitionNotice(error), true, true);
      recognition.onend = () => {
        if (active.finishMode === "pause") {
          finish(active, "Диктовка на паузе. Добавленный текст сохранён.", false, false, "paused");
        } else if (active.finishMode === "stop") {
          finish(active, "Диктовка остановлена.");
        } else {
          finish(
            active,
            inserted.size ? "Текст добавлен в черновик." : recognitionNotice("no-speech"),
            !inserted.size
          );
        }
      };
      active.started = true;
      setPhase("listening");
      setNotice(onCancelWork ? "Скажите «стоп»." : "Слушаю…");
      stopVoicePlayback();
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

  function stop(mode: "pause" | "stop") {
    if (phase === "paused") {
      setPhase("idle");
      setNotice("Диктовка остановлена.");
      return;
    }
    const active = session.current;
    if (!active?.started || active.finishMode) return;
    active.finishMode = mode;
    setPhase("finishing");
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
      data-active={phase !== "idle" || undefined}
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
      <summary aria-label={label} title={label}>
        <WorkspaceIcon name="microphone" />
        {recording && <span className={styles.recordingDot} aria-hidden="true" />}
      </summary>
      <div className={styles.voice} data-voice-panel>
        <strong>{label}</strong>
        <div className={styles.row}>
          {phase === "listening" && !onCancelWork && (
            <button type="button" onClick={() => stop("pause")}>
              Пауза диктовки
            </button>
          )}
          {!onCancelWork && (recording || phase === "paused") && (
            <button type="button" disabled={phase === "finishing"} onClick={() => stop("stop")}>
              Остановить диктовку
            </button>
          )}
          {phase !== "paused" && phase !== "idle" ? (
            <button type="button" onClick={cancel}>
              {onCancelWork ? "Закрыть микрофон" : "Отменить диктовку"}
            </button>
          ) : (
            <button type="button" disabled={disabled} onClick={() => void start()}>
              {onCancelWork
                ? "Распознать команду"
                : phase === "paused"
                  ? "Продолжить диктовку"
                  : failed
                    ? "Повторить диктовку"
                    : "Диктовать в браузере"}
            </button>
          )}
        </div>
        {interim && <small aria-label="Предварительный текст">{interim}</small>}
        {notice && <small role="status">{notice}</small>}
      </div>
    </details>
  );
}
