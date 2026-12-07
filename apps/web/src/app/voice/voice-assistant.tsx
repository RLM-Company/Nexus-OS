"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { VoiceOrb } from "../ui/kosmora-controls";
import { WorkspaceIcon } from "../workspace-icons";
import {
  abortRecognition,
  browserRecognition,
  recognitionNotice,
  type Recognition
} from "./browser-recognition";
import { playBrowserSpeech, stopBrowserSpeech, stopVoicePlayback } from "./browser-playback";
import { recognizeVoiceIntent } from "./voice-intents-core";
import {
  applyVoiceAgentEvent,
  createVoiceAgent,
  type VoiceAgentSnapshot
} from "./voice-agent-core";
import { MeetingPanel } from "./meeting-panel";
import { terminalVoiceWork, useVoiceWork } from "./voice-work";
import styles from "./voice-assistant.module.css";
import { recognitionLanguage, VoiceSettings } from "./voice-settings";

const workProgress = {
  queued: "В очереди Koswork",
  running: "Koswork выполняет задачу",
  paused: "Задача Koswork на паузе",
  awaiting_approval: "Koswork ждёт подтверждения в задаче",
  blocked: "Задача Koswork заблокирована. Откройте её для проверки.",
  completed: "Задача Koswork завершена."
} as const;

type Timing = {
  speechEnd?: number;
  recognized: number;
  sent?: number;
  reply?: number;
  spoken?: number;
};

export function VoiceAssistant({
  onClose,
  onSend,
  onNavigate,
  onDictate,
  projectId,
  canCreateTask,
  onPrepareStars,
  busy,
  canSend,
  reply,
  error
}: {
  onClose: () => void;
  onSend: (text: string) => Promise<void>;
  onNavigate: (target: string) => boolean;
  onDictate: (text: string) => void;
  projectId?: string | undefined;
  canCreateTask: boolean;
  onPrepareStars?: ((meetingId: string, taskIndex: number) => boolean) | undefined;
  busy: boolean;
  canSend: boolean;
  reply: { id: string; text: string } | null;
  error: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const sendGeneration = useRef(0);
  const previousReply = useRef(reply?.id);
  const approval = useRef<{ task: string; requestId: string } | null>(null);
  const voiceWork = useVoiceWork(projectId);
  const activeWork = voiceWork.work && !terminalVoiceWork(voiceWork.work.status);
  const allowCreate = Boolean(projectId && canCreateTask);
  const latest = useRef({ onSend, canSend, busy });
  latest.current = { onSend, canSend, busy };
  const [available, setAvailable] = useState(false);
  const [call, setCall] = useState<"idle" | "active" | "muted">("idle");
  const [listening, setListening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [taskConfirmation, setTaskConfirmation] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState("");
  const [timing, setTiming] = useState<Timing>();
  // Pure machine tracks link health; the UI's own generation guard already
  // drops late send callbacks. A link loss blocks new input until restored.
  const [machine, setMachine] = useState<VoiceAgentSnapshot>(createVoiceAgent);
  const linkLost = machine.state === "link_lost";

  function releaseRecording() {
    const current = recognition.current;
    recognition.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (current) abortRecognition(current);
  }

  function stop() {
    releaseRecording();
    if (utterance.current) stopBrowserSpeech(utterance.current);
    utterance.current = null;
    setListening(false);
    setSpeaking(false);
  }

  function finishCall() {
    pending.current = false;
    sendGeneration.current++;
    stop();
    setWaiting(false);
    setCall("idle");
    setNotice("Звонок завершён.");
  }

  const closeOnHistoryChange = useEffectEvent(() => {
    finishCall();
    onClose();
  });

  function speak(answer: string, unavailable = "Ответ доступен в чате.") {
    const current = playBrowserSpeech(
      answer.replace(/```[\s\S]*?```/g, " Код приведён в чате. ").slice(0, 12000),
      {
        onStart: () => {
          if (alive.current)
            setTiming((item) => (item?.reply ? { ...item, spoken: performance.now() } : item));
        },
        onFinish: (reason) => {
          if (!alive.current) return;
          utterance.current = null;
          setSpeaking(false);
          if (reason === "error") {
            setCall((current) => (current === "active" ? "muted" : current));
            setNotice(`Не удалось озвучить. ${unavailable}`);
          }
        }
      }
    );
    utterance.current = current;
    setSpeaking(Boolean(current));
    if (!current) {
      setCall((mode) => (mode === "active" ? "muted" : mode));
      setNotice(`Озвучивание в этой оболочке недоступно. ${unavailable}`);
    }
  }

  const pauseForDeviceChange = useEffectEvent(() => {
    if (call === "idle" && !recognition.current && !utterance.current) return;
    stop();
    setCall((current) => (current === "active" ? "muted" : current));
    setNotice(
      call === "idle"
        ? "Аудиоустройства изменились. Нажмите «Говорить», чтобы начать заново."
        : "Аудиоустройства изменились. Включите микрофон, чтобы продолжить."
    );
  });

  useEffect(() => {
    alive.current = true;
    setAvailable(Boolean(browserRecognition()));
    dialog.current?.showModal();
    const devices = navigator.mediaDevices;
    const deviceChanged = () => pauseForDeviceChange();
    devices?.addEventListener?.("devicechange", deviceChanged);
    const historyChanged = () => closeOnHistoryChange();
    window.addEventListener("popstate", historyChanged);
    return () => {
      window.removeEventListener("popstate", historyChanged);
      devices?.removeEventListener?.("devicechange", deviceChanged);
      alive.current = false;
      releaseRecording();
      if (utterance.current) stopBrowserSpeech(utterance.current);
    };
  }, []);

  useEffect(() => {
    if (!pending.current || !reply || reply.id === previousReply.current) return;
    previousReply.current = reply.id;
    pending.current = false;
    releaseRecording();
    setListening(false);
    setWaiting(false);
    setTiming((item) => (item ? { ...item, reply: performance.now() } : item));
    speak(reply.text);
  }, [reply]);

  useEffect(() => {
    if (!error || !pending.current) return;
    pending.current = false;
    setWaiting(false);
    setCall((current) => (current === "active" ? "muted" : current));
  }, [error]);

  const acceptedRequestId = voiceWork.work?.request.client_request_id;
  useEffect(() => {
    if (!acceptedRequestId || approval.current?.requestId !== acceptedRequestId) return;
    approval.current = null;
    setTaskConfirmation(null);
  }, [acceptedRequestId]);

  const confirmTask = async () => {
    const task = taskConfirmation?.trim();
    if (!task || !allowCreate || confirming || activeWork) return;
    if (approval.current?.task !== task)
      approval.current = { task, requestId: crypto.randomUUID() };
    setConfirming(true);
    setNotice("");
    try {
      const id = await voiceWork.create(task, approval.current.requestId);
      setTaskConfirmation(null);
      approval.current = null;
      setNotice(`Задача Koswork создана (${id}). Команда «стоп» отменяет эту задачу.`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Не удалось поставить задачу.");
    } finally {
      setConfirming(false);
    }
  };

  function controlWork(action: "cancel" | "pause" | "resume") {
    if (!activeWork || confirming) return;
    setConfirming(true);
    void voiceWork
      .control(action)
      .then((status) => {
        setNotice(
          status === "cancelled"
            ? "Задача Koswork остановлена."
            : status === "paused"
              ? "Задача Koswork на паузе."
              : status === "completed" || status === "failed"
                ? "Задача Koswork уже завершилась."
                : action === "pause"
                  ? "Запрошена пауза задачи Koswork."
                  : "Задача Koswork продолжена."
        );
      })
      .catch(() => {
        setNotice("Состояние задачи изменилось или связь прервалась. Проверьте её в Koswork.");
      })
      .finally(() => setConfirming(false));
  }

  const completedFiles =
    !voiceWork.unverified && voiceWork.work?.status === "completed"
      ? voiceWork.work.draft?.files
      : undefined;

  const workStatus = voiceWork.unverified ? undefined : voiceWork.work?.status;
  const progress =
    workStatus && workStatus !== "cancelled" && workStatus !== "failed"
      ? workProgress[workStatus]
      : null;

  function speakWorkResult() {
    if (!completedFiles?.length) {
      setNotice("Нет подтверждённого результата Koswork для озвучивания.");
      return;
    }
    const document = completedFiles.find(({ name }) => /\.(?:md|txt)$/iu.test(name));
    const opening = document
      ? ` Начало файла ${document.name}: ${document.content.slice(0, 1200)}`
      : "";
    stop();
    speak(
      `Задача Koswork завершена. Готовые файлы: ${completedFiles.map(({ name }) => name).join(", ")}.${opening}`,
      "Результат сохранён в Koswork."
    );
  }

  function handlePhrase(content: string, timestamps: Timing) {
    setText(content);
    setTiming(timestamps);
    if (linkLost) {
      setNotice("Связь потеряна. Фраза не отправлена. Дождитесь восстановления.");
      return;
    }
    const recognized = recognizeVoiceIntent(content);
    if (recognized.matched) {
      const { kind, payload } = recognized.intent;
      switch (kind) {
        case "navigate":
          if (payload.target && onNavigate(payload.target)) onClose();
          else setNotice("Этот раздел пока нельзя открыть голосом.");
          return;
        case "clarify":
          setNotice("Эта команда навигации недоступна голосом. Откройте нужный раздел вручную.");
          return;
        case "dictate":
          if (payload.text) onDictate(payload.text);
          setNotice("Текст добавлен в черновик.");
          return;
        case "find_chat":
          setNotice("Для поиска по названию откройте поиск чатов.");
          return;
        case "speak_reply":
          if (payload.target === "work") speakWorkResult();
          else if (reply) speak(reply.text);
          else setNotice("В этом чате пока нет ответа для озвучивания.");
          return;
        case "stop_speaking":
          stop();
          setNotice("Озвучивание остановлено.");
          return;
        case "stop_task":
          if (taskConfirmation && !confirming) {
            setTaskConfirmation(null);
            approval.current = null;
            setNotice("Поручение отменено до отправки.");
          } else if (activeWork) controlWork("cancel");
          else setNotice("Нет задачи Koswork, подтверждённой в этом голосовом диалоге.");
          return;
        case "pause_task":
        case "resume_task":
          if (activeWork) controlWork(kind === "pause_task" ? "pause" : "resume");
          else setNotice("Нет задачи Koswork, подтверждённой в этом голосовом диалоге.");
          return;
        case "create_task":
          if (activeWork) {
            setNotice("Завершите или остановите текущую голосовую задачу Koswork.");
          } else if (allowCreate && payload.task) {
            setTaskConfirmation(payload.task);
            setNotice("Проверьте поручение и подтвердите запуск в Koswork.");
          } else setNotice("Откройте проект, чтобы поставить задачу голосом.");
          return;
      }
    }
    if (taskConfirmation) {
      setTaskConfirmation(content);
      setNotice("Проверьте изменённое поручение и подтвердите его.");
      return;
    }
    if (!latest.current.canSend || latest.current.busy || pending.current) {
      setNotice("Фраза сохранена в диалоге. Освободите поле ввода или дождитесь ответа.");
      return;
    }
    previousReply.current = reply?.id;
    pending.current = true;
    const generation = ++sendGeneration.current;
    setTiming({ ...timestamps, sent: performance.now() });
    setWaiting(true);
    void latest.current.onSend(content).catch(() => {
      if (!alive.current || sendGeneration.current !== generation) return;
      pending.current = false;
      setWaiting(false);
      setCall((current) => (current === "active" ? "muted" : current));
      // A failed send is a link loss: no replay, new observation required.
      setMachine((current) =>
        applyVoiceAgentEvent(current, { type: "link_lost", reason: "SEND_FAILED" })
      );
      setNotice("Не удалось отправить фразу. Связь потеряна; повтор не выполняется.");
    });
  }

  function listen() {
    if (recognition.current || pending.current || latest.current.busy || confirming) return;
    const Constructor = browserRecognition();
    if (!Constructor) return;
    stopVoicePlayback();
    setNotice("");
    let instance: Recognition;
    try {
      instance = new Constructor();
    } catch {
      setCall((current) => (current === "active" ? "muted" : current));
      setNotice("Распознавание не удалось запустить.");
      return;
    }
    recognition.current = instance;
    setListening(true);
    instance.lang = recognitionLanguage();
    instance.continuous = false;
    instance.interimResults = false;
    let speechEnd: number | undefined;
    instance.onspeechend = () => {
      speechEnd = performance.now();
    };
    instance.onresult = ({ results }) => {
      if (recognition.current !== instance) return;
      const result = results[results.length - 1];
      const content = result?.[0]?.transcript?.trim();
      if (!content || result?.isFinal === false) return;
      releaseRecording();
      setListening(false);
      handlePhrase(content, {
        ...(speechEnd === undefined ? {} : { speechEnd }),
        recognized: performance.now()
      });
    };
    const failed = (message: string) => {
      if (recognition.current !== instance) return;
      releaseRecording();
      setListening(false);
      setCall((current) => (current === "active" ? "muted" : current));
      setNotice(message);
    };
    instance.onerror = ({ error }) => failed(recognitionNotice(error));
    instance.onend = () => failed(recognitionNotice("no-speech"));
    // Leave time after interrupting playback for its acoustic tail to clear.
    timer.current = setTimeout(
      () => {
        if (recognition.current !== instance) return;
        try {
          instance.start();
          if (recognition.current === instance)
            timer.current = setTimeout(() => failed(recognitionNotice("aborted")), 60_000);
        } catch {
          failed("Распознавание не удалось запустить.");
        }
      },
      speaking ? 250 : 0
    );
  }

  const listenNext = useEffectEvent(() => listen());
  useEffect(() => {
    if (
      call !== "active" ||
      !available ||
      !canSend ||
      listening ||
      speaking ||
      waiting ||
      busy ||
      confirming ||
      taskConfirmation !== null
    )
      return;
    // Keep the microphone closed through playback and its acoustic tail.
    const rearm = setTimeout(() => listenNext(), 250);
    return () => clearTimeout(rearm);
  }, [call, available, canSend, listening, speaking, waiting, busy, confirming, taskConfirmation]);

  const elapsed = (start?: number, end?: number) =>
    start === undefined || end === undefined ? "—" : `${Math.max(0, Math.round(end - start))} мс`;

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
                  : "Готов к разговору"
          }
        />
      </div>
      <section aria-label="Звонок помощнику">
        {call === "idle" ? (
          <button
            type="button"
            disabled={
              !available ||
              !canSend ||
              busy ||
              waiting ||
              listening ||
              confirming ||
              taskConfirmation !== null
            }
            onClick={() => {
              setCall("active");
              listen();
            }}
          >
            Позвонить помощнику
          </button>
        ) : (
          <>
            <p role="status">{call === "muted" ? "Микрофон выключен" : "Звонок активен"}</p>
            <div className={styles.actions}>
              <button
                type="button"
                onClick={() => {
                  if (call === "muted") {
                    setNotice("");
                    setCall("active");
                  } else {
                    releaseRecording();
                    setListening(false);
                    setCall("muted");
                  }
                }}
              >
                {call === "muted" ? "Включить микрофон" : "Выключить микрофон"}
              </button>
              {speaking && (
                <button type="button" onClick={stop}>
                  Прервать ответ
                </button>
              )}
              <button type="button" onClick={finishCall}>
                Завершить звонок
              </button>
            </div>
          </>
        )}
      </section>
      {!available && (
        <p role="status">
          В этой оболочке распознавание речи недоступно. Используйте текстовый чат.
        </p>
      )}
      {!canSend && !busy && <p role="status">Отправьте или очистите черновик перед разговором.</p>}
      {text && <blockquote>{text}</blockquote>}
      {(notice || error) && <p role="status">{notice || error}</p>}
      {taskConfirmation !== null && (
        <section aria-label="Подтверждение голосовой задачи">
          <label>
            Поручение Koswork
            <textarea
              maxLength={8000}
              value={taskConfirmation}
              disabled={confirming}
              onChange={(event) => setTaskConfirmation(event.target.value)}
            />
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={confirming || !allowCreate || !taskConfirmation.trim()}
              onClick={() => void confirmTask()}
            >
              Поставить задачу
            </button>
            <button
              type="button"
              disabled={confirming}
              onClick={() => {
                setTaskConfirmation(null);
                approval.current = null;
                setNotice("Задача не отправлена.");
              }}
            >
              Отменить
            </button>
          </div>
        </section>
      )}
      {voiceWork.receipt && (
        <section aria-label="Результат голосового поручения">
          {voiceWork.unverified && (
            <p role="status">Связь с Koswork прервана. Сверяем сохранённое состояние.</p>
          )}
          {!voiceWork.work && <p>Проверяем, принял ли Koswork поручение.</p>}
          {voiceWork.work && (
            <>
              <a
                href={`/?project=${encodeURIComponent(voiceWork.work.project_id)}&view=plan&work=${encodeURIComponent(voiceWork.work.id)}`}
              >
                Открыть задачу Koswork
              </a>
              {voiceWork.work.status === "completed" && (
                <ul aria-label="Готовые файлы Koswork">
                  {voiceWork.work.draft?.files.map(({ name }) => (
                    <li key={name}>
                      <a
                        href={
                          voiceWork.path +
                          "/" +
                          encodeURIComponent(voiceWork.work!.id) +
                          "/files/" +
                          encodeURIComponent(name)
                        }
                      >
                        {name}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {progress && <p>{progress}</p>}
              {Boolean(completedFiles?.length) && (
                <button type="button" disabled={listening} onClick={speakWorkResult}>
                  Озвучить результат Koswork
                </button>
              )}
              {voiceWork.work.status === "failed" && <p>Задача завершилась ошибкой.</p>}
              {voiceWork.work.status === "cancelled" && <p>Остановлено в Koswork.</p>}
            </>
          )}
        </section>
      )}
      {activeWork && (
        <div className={styles.actions}>
          <button type="button" disabled={confirming} onClick={() => controlWork("pause")}>
            Пауза задачи
          </button>
          <button type="button" disabled={confirming} onClick={() => controlWork("resume")}>
            Продолжить задачу
          </button>
          <button type="button" disabled={confirming} onClick={() => controlWork("cancel")}>
            Остановить задачу
          </button>
        </div>
      )}
      <VoiceSettings />
      <MeetingPanel
        onPrepareStars={onPrepareStars}
        onPrepareTask={
          allowCreate && !activeWork
            ? (task) => {
                releaseRecording();
                setListening(false);
                setTaskConfirmation(task);
                setNotice("Проверьте поручение встречи перед запуском Koswork.");
              }
            : undefined
        }
      />
      <div className={styles.actions}>
        {call === "idle" && (listening || speaking) && (
          <button type="button" onClick={stop}>
            Остановить
          </button>
        )}
        {call === "idle" && linkLost && (
          <button
            type="button"
            onClick={() => {
              setMachine((current) => applyVoiceAgentEvent(current, { type: "link_restored" }));
              setNotice("Связь восстановлена. Проверьте результат в чате перед повтором.");
            }}
          >
            Восстановить связь
          </button>
        )}
        {call === "idle" && !listening && !linkLost && (
          <button
            type="button"
            disabled={!available || busy || waiting || confirming}
            onClick={listen}
          >
            <WorkspaceIcon name="microphone" />
            {speaking ? "Прервать и говорить" : "Говорить"}
          </button>
        )}
        {reply && (
          <button type="button" disabled={listening || waiting} onClick={() => speak(reply.text)}>
            Повторить ответ
          </button>
        )}
        <button type="button" onClick={onClose}>
          Вернуться в чат
        </button>
      </div>
      {timing && (
        <small aria-label="Задержка голосового ответа">
          Распознавание {elapsed(timing.speechEnd, timing.recognized)} · ответ чата{" "}
          {elapsed(timing.sent, timing.reply)}
          {" · "}синтез до начала звука {elapsed(timing.reply, timing.spoken)}
        </small>
      )}
      <small>
        Распознавание и озвучивание выполняет браузер. Для ответа используется выбранная модель
        чата.
      </small>
    </dialog>
  );
}
