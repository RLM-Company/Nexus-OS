"use client";

import { useEffect, useRef, useState } from "react";
import { VoiceOrb } from "../ui/kosmora-controls";
import { WorkspaceIcon } from "../workspace-icons";
import {
  applyVoiceAgentEvent,
  createVoiceAgent,
  type VoiceAgentSnapshot
} from "./voice-agent-core";
import { recognizeVoiceIntent } from "./voice-intents-core";
import { MeetingPanel } from "./meeting-panel";
import styles from "./voice-assistant.module.css";

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

/** One explicitly started speech turn uses the existing chat, then browser synthesis. */
export function VoiceAssistant({
  onClose,
  onSend,
  onCreateTask,
  busy,
  canSend,
  reply,
  error
}: {
  onClose: () => void;
  onSend: (text: string) => Promise<void>;
  /** Present when a project context exists: confirmed voice tasks go here. */
  onCreateTask?: ((task: string) => Promise<{ id: string }>) | undefined;
  busy: boolean;
  canSend: boolean;
  reply: { id: string; text: string } | null;
  error: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const turn = useRef(0);
  const pending = useRef(false);
  const previousReply = useRef(reply?.id);
  const latest = useRef({ onSend, onCreateTask, canSend, busy });
  latest.current = { onSend, onCreateTask, canSend, busy };
  const [available, setAvailable] = useState(false);
  const [listening, setListening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [taskConfirmation, setTaskConfirmation] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  // The pure core machine is the single source of voice state; React mirrors it.
  const [machine, setMachine] = useState<VoiceAgentSnapshot>(createVoiceAgent);

  const stop = () => {
    turn.current++;
    recognition.current?.stop();
    if (timer.current) clearTimeout(timer.current);
    window.speechSynthesis?.cancel();
    setListening(false);
    setSpeaking(false);
  };
  useEffect(() => {
    alive.current = true;
    const browser = window as SpeechWindow;
    setAvailable(Boolean(browser.SpeechRecognition || browser.webkitSpeechRecognition));
    dialog.current?.showModal();
    return () => {
      alive.current = false;
      turn.current++;
      recognition.current?.stop();
      if (timer.current) clearTimeout(timer.current);
      window.speechSynthesis?.cancel();
    };
  }, []);
  useEffect(() => {
    if (!pending.current || !reply || reply.id === previousReply.current) return;
    previousReply.current = reply.id;
    pending.current = false;
    setWaiting(false);
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setNotice("Ответ готов в чате. Озвучивание в этом браузере недоступно.");
      return;
    }
    const spoken = new SpeechSynthesisUtterance(
      reply.text.replace(/```[\s\S]*?```/g, " Код приведён в чате. ").slice(0, 12000)
    );
    const speechTurn = turn.current;
    spoken.lang = "ru-RU";
    spoken.onend = () => {
      if (alive.current && turn.current === speechTurn) {
        setSpeaking(false);
        setMachine((current) => applyVoiceAgentEvent(current, { type: "speak_finished" }));
      }
    };
    spoken.onerror = () => {
      if (alive.current && turn.current === speechTurn) {
        setSpeaking(false);
        setMachine((current) => applyVoiceAgentEvent(current, { type: "speak_finished" }));
        setNotice("Не удалось озвучить ответ. Он сохранён в чате.");
      }
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(spoken);
    setSpeaking(true);
    setMachine((current) => applyVoiceAgentEvent(current, { type: "speak_started" }));
  }, [reply]);
  useEffect(() => {
    if (error && pending.current) {
      pending.current = false;
      setWaiting(false);
    }
  }, [error]);

  /** Explicit confirmation turns a recognized utterance into a real project
   * task through the existing Work API. Without a project callback the task
   * stays local with an honest notice. */
  const confirmTask = async () => {
    const task = taskConfirmation;
    if (!task || confirming) return;
    setConfirming(true);
    setNotice("");
    try {
      if (!latest.current.onCreateTask) {
        setNotice("Проект не открыт: голосовая постановка задачи недоступна.");
        setTaskConfirmation(null);
        return;
      }
      const work = await latest.current.onCreateTask(task);
      setTaskConfirmation(null);
      setNotice(`Задача создана (${work.id}). Она поставлена в очередь проекта.`);
      setMachine((current) => applyVoiceAgentEvent(current, { type: "task_started" }));
      setMachine((current) => applyVoiceAgentEvent(current, { type: "task_finished" }));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Не удалось поставить задачу.");
    } finally {
      setConfirming(false);
    }
  };
  const listen = () => {
    if (pending.current || latest.current.busy || !latest.current.canSend) return;
    const browser = window as SpeechWindow;
    const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Constructor) return;
    stop();
    setNotice("");
    const token = ++turn.current;
    const instance = new Constructor();
    recognition.current = instance;
    instance.lang = "ru-RU";
    instance.continuous = false;
    instance.interimResults = false;
    let delivered = false;
    instance.onresult = (event) => {
      if (!alive.current || token !== turn.current || delivered) return;
      const content = event.results[event.results.length - 1]?.[0]?.transcript?.trim();
      if (!content) return;
      delivered = true;
      instance.stop();
      setText(content);
      setListening(false);
      if (timer.current) clearTimeout(timer.current);
      setMachine((current) =>
        applyVoiceAgentEvent(current, { type: "speech_ended", transcript: content })
      );
      // Local intents never touch the model; unknown text follows the old chat path.
      const recognized = recognizeVoiceIntent(content);
      if (recognized.matched) {
        const intent = recognized.intent;
        setMachine((current) => applyVoiceAgentEvent(current, { type: "intent_resolved", intent }));
        // Any local handling ends the turn without a model call.
        const finishLocal = () =>
          setMachine((current) => applyVoiceAgentEvent(current, { type: "local_handled" }));
        if (intent.kind === "stop_speaking") {
          stop();
          finishLocal();
          setNotice("Озвучивание остановлено.");
          return;
        }
        if (intent.kind === "dictate") {
          finishLocal();
          setNotice(`Распознано для диктовки: ${intent.payload.text ?? ""}`);
          return;
        }
        if (intent.kind === "navigate" || intent.kind === "find_chat") {
          finishLocal();
          setNotice(
            `Локальная команда распознана (${intent.kind}). Откройте соответствующий раздел или уточните.`
          );
          return;
        }
        if (intent.kind === "speak_reply") {
          finishLocal();
          setNotice("Ответ появится в чате после отправки фразы; озвучу его здесь.");
          return;
        }
        if (intent.kind === "stop_task") {
          finishLocal();
          setNotice("Остановка задач выполняется в рабочем режиме; голосового доступа нет.");
          return;
        }
        // create_task requires explicit confirmation — never auto-dispatched.
        if (latest.current.onCreateTask) {
          setTaskConfirmation(intent.payload.task ?? "");
          setNotice("Задача распознана. Подтвердите отправку или отмените.");
        } else {
          setNotice(
            `Задача распознана: «${intent.payload.task ?? ""}». Откройте проект, чтобы поставить задачу голосом.`
          );
        }
        return;
      }
      setMachine((current) => applyVoiceAgentEvent(current, { type: "unknown_utterance" }));
      if (!latest.current.canSend || latest.current.busy) {
        setNotice("Фраза распознана, но чат занят. Повторите после завершения ответа.");
        return;
      }
      previousReply.current = reply?.id;
      pending.current = true;
      setWaiting(true);
      void latest.current.onSend(content).catch(() => {
        pending.current = false;
        if (alive.current) {
          setWaiting(false);
          setNotice("Не удалось отправить фразу. Проверьте историю перед повтором.");
        }
      });
    };
    instance.onerror = () => {
      if (alive.current && token === turn.current) {
        setListening(false);
        setNotice("Не удалось распознать речь. Проверьте доступ к микрофону.");
      }
    };
    instance.onend = () => {
      if (alive.current && token === turn.current) setListening(false);
    };
    try {
      instance.start();
      setListening(true);
      setMachine((current) => applyVoiceAgentEvent(current, { type: "speech_started" }));
      timer.current = setTimeout(() => {
        if (alive.current && token === turn.current) {
          stop();
          setNotice("Запись остановлена через 60 секунд. Нажмите «Говорить» для следующей фразы.");
        }
      }, 60000);
    } catch {
      setListening(false);
      setNotice("Распознавание не удалось запустить.");
    }
  };

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="voice-assistant-title"
      onCancel={onClose}
    >
      <header>
        <h2 id="voice-assistant-title">Голосовой помощник</h2>
        <button type="button" aria-label="Закрыть голосового помощника" onClick={onClose}>
          <WorkspaceIcon name="close" />
        </button>
      </header>
      <div className={styles.stage}>
        <VoiceOrb
          active={listening || speaking}
          label={
            listening
              ? "Слушаю…"
              : waiting || busy
                ? "Подготавливаю ответ…"
                : speaking
                  ? "Отвечаю…"
                  : machine.state === "mic_denied" || machine.state === "mic_error"
                    ? "Микрофон недоступен"
                    : "Готов к разговору"
          }
        />
        <span className={styles.srOnly} aria-live="polite">
          Состояние: {machine.state}
        </span>
      </div>
      <p>Нажмите «Говорить». Фраза отправится в текущий чат, ответ прозвучит голосом.</p>
      {!available && (
        <p role="status">
          В этом браузере распознавание речи недоступно. Используйте текстовый чат.
        </p>
      )}
      {!canSend && !busy && <p role="status">Отправьте или очистите черновик перед разговором.</p>}
      {text && <blockquote>{text}</blockquote>}
      {(notice || error) && <p role="status">{notice || error}</p>}
      {taskConfirmation && (
        <section aria-label="Подтверждение голосовой задачи">
          <blockquote>{taskConfirmation}</blockquote>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={confirming || !onCreateTask}
              onClick={() => void confirmTask()}
            >
              Поставить задачу
            </button>
            <button
              type="button"
              disabled={confirming}
              onClick={() => {
                setTaskConfirmation(null);
                setNotice("Задача не отправлена.");
              }}
            >
              Отменить
            </button>
          </div>
        </section>
      )}
      <MeetingPanel />
      <div className={styles.actions}>
        {listening || speaking ? (
          <button type="button" onClick={stop}>
            Остановить
          </button>
        ) : (
          <button
            type="button"
            disabled={!available || !canSend || busy || waiting}
            onClick={listen}
          >
            <WorkspaceIcon name="microphone" />
            Говорить
          </button>
        )}
        <button type="button" onClick={onClose}>
          Вернуться в чат
        </button>
      </div>
      <small>
        Распознавание и озвучивание выполняет браузер. Для ответа используется выбранная модель
        чата.
      </small>
    </dialog>
  );
}
