"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type DialogEvent, DesktopWake, useDesktopWake } from "./desktop-wake";
import { AgendaPanel, useAgendaCommand } from "./voice-agenda-panel";
import { DesktopComputerButton } from "../desktop-computer-button";
import { computerGoal, quickAnswer, spokenText } from "./voice-shortcuts";
import { VoiceOrb } from "../ui/kosmora-controls";
import { WorkspaceIcon } from "../workspace-icons";
import {
  abortRecognition,
  browserRecognition,
  recognitionNotice,
  type Recognition
} from "./browser-recognition";
import { playBrowserSpeech, stopBrowserSpeech, stopVoicePlayback } from "./browser-playback";
import { defaultName, validName, wakePhrase } from "./activation";
import {
  briefSpeech,
  bookCommand,
  lookup,
  searchVoice,
  type Source,
  type Lookup
} from "./voice-tools";
import { useVoiceBook } from "./voice-agenda-panel";
import { replaceTimer } from "./voice-agenda";
import { stripAddress, answerLocal, localCommand, type LocalCommand } from "./local-commands";
import { recognizeVoiceIntent } from "./voice-intents-core";
import {
  applyVoiceAgentEvent,
  createVoiceAgent,
  type VoiceAgentEvent,
  type VoiceAgentSnapshot
} from "./voice-agent-core";
import { MeetingPanel } from "./meeting-panel";
import { collectWatches, workQuestion, workAnswer } from "./voice-followup";
import { verifyVoiceFiles } from "./verified-work";
import { terminalVoiceWork, useVoiceWork } from "./voice-work";
import styles from "./voice-assistant.module.css";
import { voiceControl, voiceVolume, saveVoiceVolume } from "./voice-output";
import { briefReplies, recognitionLanguage, VoiceSettings } from "./voice-settings";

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

function windowHasComputer() {
  const w = window as Window & {
    kosmoraDesktopWork?: { open?: unknown };
    kosmoraDesktopComputer?: { open?: unknown };
  };
  return (
    typeof w.kosmoraDesktopWork?.open === "function" ||
    typeof w.kosmoraDesktopComputer?.open === "function"
  );
}
export function VoiceAssistant({
  ownerScope,
  workMode = false,
  recognitionSource = browserRecognition,
  onClose,
  onSend,
  onReconnect,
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
  /** Session-scoped recognizer. A desktop STT bridge must support abort and final results. */
  workMode?: boolean;
  ownerScope?: string | null;
  recognitionSource?: typeof browserRecognition;
  onClose: () => void;
  onSend: (text: string) => Promise<void>;
  onReconnect: (signal: AbortSignal) => Promise<void>;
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
  const reconnecting = useRef<AbortController | null>(null);
  const previousReply = useRef(reply?.id);
  const approval = useRef<{ task: string; requestId: string } | null>(null);
  const voiceWork = useVoiceWork(projectId, ownerScope);
  const activeWork = voiceWork.work && !terminalVoiceWork(voiceWork.work.status);
  const allowCreate = Boolean(projectId && canCreateTask);
  const latest = useRef({ onSend, canSend, busy });
  latest.current = { onSend, canSend, busy };
  const [available, setAvailable] = useState(false);
  const [call, setCall] = useState<"idle" | "active" | "muted">("idle");
  const desktopWake = useDesktopWake();
  const native = desktopWake?.onDialog ? desktopWake.dialog : undefined;
  const [nativeState, setNativeState] = useState<"off" | "loading" | "ready">("off");
  const nativeActive = useRef(false);
  const [turn, setTurn] = useState(0);
  function closeNative() {
    if (!nativeActive.current) return;
    nativeActive.current = false;
    setNativeState("off");
    void native?.("close").catch(() => {});
  }
  async function beginNative() {
    if (!native || nativeActive.current) return;
    stop();
    setNotice("");
    nativeActive.current = true;
    setNativeState("loading");
    const ok = await native("start").catch(() => false);
    if (!ok && alive.current && nativeActive.current) {
      closeNative();
      setNotice(
        "Разговор не начат. Проверьте локальный модуль, фокус окна и разрешение микрофона."
      );
    }
  }
  const nameKey = ownerScope ? "kosmora:voice-name.v1:" + ownerScope : null;
  const [name, setName] = useState(defaultName);
  const [draftName, setDraftName] = useState(defaultName);
  const [nameStatus, setNameStatus] = useState("");
  const [byName, setByName] = useState(false);
  const [until, setUntil] = useState(0);
  useEffect(() => {
    let selected = defaultName;
    try {
      if (nameKey) selected = validName(localStorage.getItem(nameKey) ?? "") ?? defaultName;
    } catch {
      /* Session only */
    }
    setName(selected);
    setDraftName(selected);
  }, [nameKey]);
  useEffect(() => {
    if (!until) return;
    if (call !== "active") {
      setUntil(0);
      return;
    }
    const expiry = setTimeout(() => setUntil(0), Math.max(0, until - performance.now()));
    return () => clearTimeout(expiry);
  }, [call, until]);
  function saveName(value: string) {
    const selected = validName(value);
    if (!selected) return;
    setName(selected);
    setDraftName(selected);
    setNameStatus("Имя действует до закрытия окна.");
    if (nameKey)
      try {
        localStorage.setItem(nameKey, selected);
        setNameStatus("Имя сохранено в этом браузере.");
      } catch {
        /* Session only */
      }
  }
  const [listening, setListening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [taskConfirmation, setTaskConfirmation] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const library = useVoiceBook();
  const [showBook, setShowBook] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  const [searched, setSearched] = useState("");
  const [checkingFiles, setCheckingFiles] = useState(false);
  const lookupRequest = useRef<AbortController | null>(null);
  const agendaCommand = useAgendaCommand();
  const [pcDispatched, setPcDispatched] = useState(false);
  const [pcGoal, setPcGoal] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [alarm, setAlarm] = useState<{ deadline: number; done: boolean } | null>(null);
  const [notice, setNotice] = useState("");
  const [timing, setTiming] = useState<Timing>();
  const [checkingLink, setCheckingLink] = useState(false);
  // Pure machine tracks link health; the UI's own generation guard already
  // drops late send callbacks. A link loss blocks new input until restored.
  const [machine, setMachine] = useState<VoiceAgentSnapshot>(createVoiceAgent);
  const machineRef = useRef(machine);
  const linkLost = machine.state === "link_lost";
  function transition(event: VoiceAgentEvent) {
    machineRef.current = applyVoiceAgentEvent(machineRef.current, event);
    setMachine(machineRef.current);
  }

  function releaseRecording() {
    const current = recognition.current;
    recognition.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (current) abortRecognition(current);
  }

  function stop() {
    transition({ type: "stop" });
    releaseRecording();
    if (utterance.current) stopBrowserSpeech(utterance.current);
    utterance.current = null;
    setListening(false);
    setSpeaking(false);
  }

  function cancelLookup() {
    if (alive.current) setCheckingFiles(false);
    lookupRequest.current?.abort();
    lookupRequest.current = null;
  }
  function finishCall() {
    cancelLookup();
    closeNative();
    reconnecting.current?.abort();
    reconnecting.current = null;
    setCheckingLink(false);
    pending.current = false;
    sendGeneration.current++;
    stop();
    setWaiting(false);
    setCall("idle");
    setByName(false);
    setUntil(0);
    setNotice("Звонок завершён.");
  }

  const closeOnHistoryChange = useEffectEvent(() => {
    finishCall();
    onClose();
  });

  function speak(answer: string, unavailable = "Ответ доступен в чате.", localOnly = false) {
    if (machineRef.current.state === "link_lost") return;
    if (machineRef.current.state !== "idle" && machineRef.current.state !== "executing") stop();
    if (voiceVolume(ownerScope) === 0) {
      setNotice(answer);
      return;
    }
    transition({ type: "speak_started" });
    const generation = sendGeneration.current;
    const current = playBrowserSpeech(spokenText(answer), {
      owner: ownerScope ?? null,
      localOnly: localOnly || nativeActive.current,
      onStart: () => {
        if (alive.current)
          setTiming((item) => (item?.reply ? { ...item, spoken: performance.now() } : item));
      },
      onFinish: (reason) => {
        if (!alive.current || generation !== sendGeneration.current) return;
        transition({ type: "speak_finished" });
        utterance.current = null;
        setSpeaking(false);
        if (reason === "error") {
          setCall((current) => (current === "active" ? "muted" : current));
          setNotice(`Не удалось озвучить. ${unavailable}`);
        }
      }
    });
    utterance.current = current;
    setSpeaking(Boolean(current));
    if (!current) {
      transition({ type: "speak_finished" });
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
    setAvailable(Boolean(recognitionSource()));
  }, [recognitionSource]);
  useEffect(() => {
    alive.current = true;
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
      cancelLookup();
      sendGeneration.current++;
      reconnecting.current?.abort();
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
    if (machineRef.current.state === "executing") transition({ type: "task_finished" });
    setTiming((item) => (item ? { ...item, reply: performance.now() } : item));
    speak(briefReplies(ownerScope) ? briefSpeech(reply.text) : reply.text);
  }, [reply]);

  useEffect(() => {
    if (!error || !pending.current) return;
    loseConnection("SEND_FAILED");
  }, [error]);

  function loseConnection(reason: string) {
    cancelLookup();
    if (nativeActive.current) {
      closeNative();
      setCall("idle");
    }
    transition({ type: "link_lost", reason });
    sendGeneration.current++;
    pending.current = false;
    releaseRecording();
    if (utterance.current) stopBrowserSpeech(utterance.current);
    utterance.current = null;
    setListening(false);
    setSpeaking(false);
    setWaiting(false);
    setCall((current) => (current === "active" ? "muted" : current));
    setNotice("Связь потеряна. Повтор не выполняется; проверьте состояние чата.");
  }
  const offline = useEffectEvent(() => loseConnection("BROWSER_OFFLINE"));
  useEffect(() => {
    const lost = () => offline();
    window.addEventListener("offline", lost);
    return () => window.removeEventListener("offline", lost);
  }, []);

  async function recoverLink() {
    if (reconnecting.current || !linkLost) return;
    const controller = new AbortController();
    reconnecting.current = controller;
    setCheckingLink(true);
    const generation = sendGeneration.current;
    try {
      await onReconnect(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      if (!alive.current || controller.signal.aborted || generation !== sendGeneration.current)
        return;
      transition({ type: "link_reconciled" });
      setNotice(
        "Соединение проверено, состояние чата обновлено. Прошлая фраза не отправляется повторно. Включите микрофон для новой фразы."
      );
    } catch {
      if (alive.current && !controller.signal.aborted && generation === sendGeneration.current)
        setNotice("Соединение не подтверждено. Восстановите доступ и повторите проверку.");
    } finally {
      if (reconnecting.current === controller) {
        reconnecting.current = null;
        if (alive.current) setCheckingLink(false);
      }
    }
  }

  const acceptedRequestId = voiceWork.work?.request.client_request_id;
  useEffect(() => {
    if (!acceptedRequestId || approval.current?.requestId !== acceptedRequestId) return;
    approval.current = null;
    setTaskConfirmation(null);
  }, [acceptedRequestId]);

  const confirmTask = async () => {
    const task = taskConfirmation?.trim();
    if (!task || !allowCreate || confirming || activeWork || waiting) return;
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

  async function reportWork(kind: "plan" | "status") {
    if (waiting || lookupRequest.current || confirming) return;
    const saved =
      !voiceWork.receipt && ownerScope && projectId && library?.followup?.enabled
        ? collectWatches(ownerScope).filter((item) => item.project === projectId)
        : [];
    const receipt = voiceWork.receipt ?? (saved.length === 1 ? saved[0]?.receipt : null);
    if (saved.length > 1) {
      const message = "В проекте несколько поручений. Выберите задачу в Koswork.";
      setNotice(message);
      speak(message, message, true);
      return;
    }
    if (!projectId || !receipt) {
      const msg = "В этом проекте нет голосового поручения.";
      setNotice(msg);
      speak(msg, msg, true);
      return;
    }
    const request = new AbortController();
    lookupRequest.current = request;
    setWaiting(true);
    setCheckingFiles(true);
    setNotice("Уточняю состояние задачи…");
    try {
      const answer = await workAnswer(
        kind,
        projectId,
        receipt,
        AbortSignal.any([request.signal, AbortSignal.timeout(10000)])
      );
      if (!request.signal.aborted && alive.current) {
        setNotice(answer);
        speak(answer, answer, true);
      }
    } catch {
      if (!request.signal.aborted && alive.current)
        setNotice("Не удалось проверить задачу. Откройте Koswork.");
    } finally {
      if (lookupRequest.current === request) {
        lookupRequest.current = null;
        setWaiting(false);
        setCheckingFiles(false);
      }
    }
  }
  async function speakWorkResult() {
    if (lookupRequest.current || waiting || busy || confirming) return;
    if (!projectId || !voiceWork.work || !completedFiles?.length) {
      setNotice("Нет подтверждённого результата Koswork для озвучивания.");
      return;
    }
    stop();
    const request = new AbortController();
    lookupRequest.current = request;
    setCheckingFiles(true);
    setWaiting(true);
    setNotice("Сверяю содержимое файлов Koswork…");
    try {
      const answer = await verifyVoiceFiles(
        projectId,
        voiceWork.work.id,
        completedFiles,
        AbortSignal.any([request.signal, AbortSignal.timeout(15000)])
      );
      if (!request.signal.aborted && alive.current) {
        setNotice("Содержимое файлов совпадает с результатом Koswork.");
        speak(answer, "Содержимое совпадает. Откройте файлы в Koswork.", true);
      }
    } catch {
      if (!request.signal.aborted && alive.current)
        setNotice(
          "Не удалось подтвердить содержимое файлов. Проверьте доступ и результат в Koswork."
        );
    } finally {
      if (lookupRequest.current === request) {
        lookupRequest.current = null;
        setWaiting(false);
        setCheckingFiles(false);
      }
    }
  }

  const onAlarm = useEffectEvent((deadline: number) => {
    if (!alive.current || alarm?.deadline !== deadline || alarm.done) return;
    setAlarm({ deadline, done: true });
    // Never cut off dictation or a reply, or unmute a paused call.
    if (
      !listening &&
      !speaking &&
      !waiting &&
      !busy &&
      !confirming &&
      call === "idle" &&
      machineRef.current.state === "idle"
    )
      speak("Время вышло.", "Время вышло.", Boolean(desktopWake));
  });
  useEffect(() => {
    if (!alarm || alarm.done) return;
    const timeout = setTimeout(
      () => onAlarm(alarm.deadline),
      Math.max(0, alarm.deadline - Date.now())
    );
    return () => clearTimeout(timeout);
  }, [alarm]);

  function runLocal(command: LocalCommand, desktop = false) {
    const deadline = library
      ? (library.data.entries.find((e) => e.kind === "timer")?.due ?? null)
      : (alarm?.deadline ?? null);
    const result = answerLocal(command, Date.now(), deadline);
    if (library) {
      if (result.deadline !== deadline) {
        const next = replaceTimer(library.data, result.deadline);
        if (!next) result.answer = "Сначала удалите ненужные записи.";
        else if (!library.save(next)) result.answer += " Только в текущем сеансе.";
      }
    } else if (result.deadline === null) setAlarm(null);
    else if (command.kind === "start" && result.deadline !== alarm?.deadline)
      setAlarm({ deadline: result.deadline, done: false });
    const answer =
      desktop && command.kind === "help"
        ? "Спросите время или дату, поставьте таймер на пять минут или скажите «Отмени таймер»."
        : result.answer;
    setNotice(answer);
    speak(answer, answer, desktop);
  }

  async function find(info: Lookup) {
    cancelLookup();
    const request = new AbortController();
    lookupRequest.current = request;
    setSources([]);
    setWaiting(true);
    setNotice("Ищу…");
    try {
      const results = await searchVoice(
        info,
        AbortSignal.any([request.signal, AbortSignal.timeout(15000)])
      );
      if (request.signal.aborted) return;
      setSources(results);
      setSearched(new Date().toLocaleString("ru-RU"));
      const answer = !results.length
        ? "Совпадений не найдено."
        : info.kind === "history"
          ? "Нашёл совпадения в истории чатов."
          : info.kind === "weather"
            ? "Нашёл источники о погоде. Проверьте город и дату в прогнозе."
            : "Результаты поиска готовы.";
      setNotice(answer);
      speak(answer, answer);
    } catch {
      if (!request.signal.aborted) {
        const msg =
          info.kind === "history"
            ? "Не удалось проверить историю чатов."
            : "Поиск недоступен. Данные не получены.";
        setNotice(msg);
        speak(msg, msg);
      }
    } finally {
      if (lookupRequest.current === request) {
        lookupRequest.current = null;
        setWaiting(false);
      }
    }
  }
  function handlePhrase(content: string, timestamps: Timing, addressed: boolean) {
    setText(content);
    setTiming(timestamps);
    if (machineRef.current.state === "link_lost") {
      setNotice("Связь потеряна. Фраза не отправлена. Дождитесь восстановления.");
      return;
    }
    const alias = addressed ? "" : name;
    const phrase = stripAddress(content.trim(), alias);
    const control = voiceControl(phrase, voiceVolume(ownerScope));
    if (control?.kind === "sleep") {
      finishCall();
      stopVoicePlayback();
      setNotice("Микрофон выключен. Для продолжения нажмите «Говорить».");
      return;
    }
    if (control && !taskConfirmation) {
      transition({ type: "local_handled" });
      if (control.kind !== "volume") {
        setNotice("Назовите громкость голоса от 0 до 100 процентов.");
        return;
      }
      if (!saveVoiceVolume(ownerScope, control.percent)) {
        setNotice("Не удалось сохранить громкость в браузере.");
        return;
      }
      const result = "Громкость ответов — " + control.percent + " %.";
      setNotice(result);
      if (control.percent > 0) speak(result, result);
      return;
    }
    if (!taskConfirmation) {
      const question = workQuestion(phrase);
      if (question) {
        transition({ type: "local_handled" });
        void reportWork(question);
        return;
      }
      const info = lookup(phrase);
      if (info) {
        transition({ type: "local_handled" });
        void find(info);
        return;
      }
      const note = library && bookCommand(phrase, library.book);
      if (note && library) {
        transition({ type: "local_handled" });
        if (note.command) {
          const cmd = localCommand(note.command, "");
          if (cmd) {
            runLocal(cmd);
            return;
          }
          const answer = quickAnswer(note.command, "", new Date());
          if (answer) {
            setNotice(answer);
            speak(answer, answer);
          }
          return;
        }
        setShowBook(true);
        const saved = note.next === library.book || library.writeBook(note.next);
        const answer = note.answer + (saved ? "" : " До закрытия приложения.");
        setNotice(answer);
        speak(answer, answer, true);
        return;
      }
    }
    const goal = computerGoal(content, alias);
    if (goal !== null) {
      transition({ type: "local_handled" });
      if (!workMode || !projectId) setNotice("Для работы на ПК откройте проект в Koswork.");
      else if (!windowHasComputer())
        setNotice("Для управления ПК требуется приложение Kosmora для Windows.");
      else if (!allowCreate || activeWork || taskConfirmation || confirming || busy || !canSend)
        setNotice("Завершите текущую задачу или освободите поле ввода.");
      else if (!goal || goal.length > 2000) setNotice("Уточните поручение для компьютера.");
      else {
        finishCall();
        setText("");
        setPcGoal(goal);
        setNotice("Проверьте поручение. Доступ к компьютеру подтверждается отдельно в приложении.");
      }
      return;
    }
    const quick = agendaCommand(content, alias) ?? quickAnswer(content, alias, new Date());
    if (quick) {
      transition({ type: "local_handled" });
      setNotice(quick);
      speak(quick, quick);
      return;
    }
    const command = localCommand(content, alias);
    if (command) {
      transition({ type: "local_handled" });
      runLocal(command);
      return;
    }
    const recognized = recognizeVoiceIntent(content, addressed ? "" : name);
    if (recognized.matched) {
      transition({ type: "local_handled" });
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
          if (payload.query && !taskConfirmation) void find({ kind: "history", q: payload.query });
          return;
        case "speak_reply":
          if (payload.target === "work") void speakWorkResult();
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
      transition({ type: "local_handled" });
      setTaskConfirmation(content);
      setNotice("Проверьте изменённое поручение и подтвердите его.");
      return;
    }
    if (!latest.current.canSend || latest.current.busy || pending.current) {
      transition({ type: "local_handled" });
      setNotice("Фраза сохранена в диалоге. Освободите поле ввода или дождитесь ответа.");
      return;
    }
    previousReply.current = reply?.id;
    pending.current = true;
    transition({ type: "task_started" });
    const generation = ++sendGeneration.current;
    setTiming({ ...timestamps, sent: performance.now() });
    setWaiting(true);
    void latest.current.onSend(content).catch(() => {
      if (!alive.current || sendGeneration.current !== generation) return;
      loseConnection("SEND_FAILED");
    });
  }

  function listen(named = false) {
    if (machineRef.current.state === "link_lost") return;
    if (recognition.current || pending.current || latest.current.busy || confirming) return;
    const Constructor = recognitionSource();
    if (!Constructor) return;
    stopVoicePlayback();
    stop();
    transition({ type: "mic_granted" });
    transition({ type: "speech_started" });
    setNotice("");
    let instance: Recognition;
    try {
      instance = new Constructor();
    } catch {
      transition({ type: "mic_error", code: "RECOGNITION_UNAVAILABLE" });
      setCall((current) => (current === "active" ? "muted" : current));
      setNotice("Распознавание не удалось запустить.");
      return;
    }
    recognition.current = instance;
    setListening(true);
    instance.lang = recognitionLanguage(ownerScope);
    instance.continuous = false;
    instance.interimResults = false;
    let speechEnd: number | undefined;
    instance.onspeechend = () => {
      speechEnd = performance.now();
    };
    instance.onresult = ({ results }) => {
      if (recognition.current !== instance) return;
      const result = results[results.length - 1];
      const raw = result?.[0]?.transcript?.trim();
      if (!raw || result?.isFinal === false) return;
      releaseRecording();
      setListening(false);
      const now = performance.now();
      const content = named ? wakePhrase(raw, name, until, now) : raw;
      if (!content) {
        transition({ type: "stop" });
        setUntil(content === "" ? now + 8000 : 0);
        return;
      }
      setUntil(0);
      transition({ type: "speech_ended", transcript: content });
      handlePhrase(
        content,
        {
          ...(speechEnd === undefined ? {} : { speechEnd }),
          recognized: performance.now()
        },
        named
      );
    };
    const failed = (message: string) => {
      if (recognition.current !== instance) return;
      releaseRecording();
      setListening(false);
      setCall((current) => (current === "active" ? "muted" : current));
      transition({ type: "mic_error", code: "RECOGNITION_FAILED" });
      setNotice(message);
    };
    instance.onerror = ({ error }) => {
      if (named && error === "no-speech" && recognition.current === instance) {
        releaseRecording();
        setListening(false);
        transition({ type: "stop" });
        return;
      }
      failed(recognitionNotice(error));
    };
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

  const pauseHidden = useEffectEvent(() => {
    if (byName && call === "active" && document.hidden) {
      releaseRecording();
      setListening(false);
      setUntil(0);
      setCall("muted");
    }
  });
  useEffect(() => {
    const changed = () => pauseHidden();
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  const nativeEvent = useEffectEvent((event: DialogEvent) => {
    if (!alive.current || !nativeActive.current) return;
    if (event.kind === "ready") {
      setNativeState("ready");
      setCall("active");
      return;
    }
    if (event.kind === "interrupt") {
      if (speaking && call === "active") stop();
      return;
    }
    if (event.kind === "text") {
      setListening(false);
      setTurn((t) => t + 1);
      if (
        call !== "active" ||
        !listening ||
        speaking ||
        waiting ||
        busy ||
        !canSend ||
        linkLost ||
        confirming ||
        taskConfirmation !== null ||
        document.hidden
      )
        return;
      transition({ type: "speech_ended", transcript: event.text });
      handlePhrase(event.text, { recognized: performance.now() }, false);
      return;
    }
    finishCall();
    if (event.kind === "timeout") setNotice("Время ожидания истекло. Микрофон выключен.");
    if (event.kind === "error")
      setNotice("Не удалось распознать речь. Проверьте устройство ввода.");
  });
  useEffect(() => {
    if (!desktopWake?.onDialog) return;
    const unsubscribe = desktopWake.onDialog((event) => nativeEvent(event));
    return () => {
      unsubscribe();
      if (nativeActive.current) {
        nativeActive.current = false;
        void desktopWake.dialog?.("close").catch(() => {});
      }
    };
  }, [desktopWake]);
  useEffect(() => {
    if (!native || nativeState !== "ready") return;
    const mode =
      call !== "active" || linkLost || waiting || busy || confirming || taskConfirmation !== null
        ? "pause"
        : speaking
          ? "interrupt"
          : canSend
            ? "listen"
            : "pause";
    let cancelled = false;
    function sendMode() {
      if (!nativeActive.current || !native) return;
      setListening(mode === "listen");
      if (mode === "listen") {
        transition({ type: "mic_granted" });
        transition({ type: "speech_started" });
      }
      void native(mode)
        .catch(() => false)
        .then((ok) => {
          if (!ok && !cancelled) nativeEvent({ kind: "error" });
        });
    }
    const delay = mode === "listen" ? setTimeout(sendMode, 300) : null;
    if (!delay) sendMode();
    return () => {
      cancelled = true;
      if (delay) clearTimeout(delay);
    };
  }, [
    native,
    nativeState,
    call,
    linkLost,
    waiting,
    busy,
    confirming,
    taskConfirmation,
    speaking,
    canSend,
    turn
  ]);

  const listenNext = useEffectEvent(() => listen(byName));
  useEffect(() => {
    if (
      nativeState !== "off" ||
      call !== "active" ||
      linkLost ||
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
  }, [
    nativeState,
    call,
    linkLost,
    available,
    canSend,
    listening,
    speaking,
    waiting,
    busy,
    confirming,
    taskConfirmation
  ]);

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
              ? byName
                ? until
                  ? "Слушаю команду…"
                  : "Жду обращения «" + name + "»"
                : "Слушаю…"
              : waiting || busy
                ? "Подготавливаю ответ…"
                : speaking
                  ? "Отвечаю…"
                  : "Готов к разговору"
          }
        />
      </div>
      {pcGoal === null && call === "idle" && (
        <details className={styles.activation}>
          <summary>Активация по имени · {name}</summary>
          <label>
            Имя помощника
            <input
              disabled={listening}
              autoComplete="off"
              maxLength={32}
              value={draftName}
              onChange={(e) => {
                setDraftName(e.target.value);
                setNameStatus("");
              }}
            />
          </label>
          {!validName(draftName) && (
            <small role="alert">
              Введите от 2 до 32 символов. Допустимы буквы, пробелы и дефис, до трёх слов.
            </small>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={listening || !validName(draftName) || draftName === name}
              onClick={() => saveName(draftName)}
            >
              Сохранить имя
            </button>
            <button
              type="button"
              disabled={listening || (name === defaultName && draftName === defaultName)}
              onClick={() => saveName(defaultName)}
            >
              Сбросить
            </button>
          </div>
          {nameStatus && <small role="status">{nameStatus}</small>}
          {desktopWake ? (
            <DesktopWake
              onCommand={(cmd) => runLocal(cmd, true)}
              disabled={speaking || busy || waiting || confirming || !!taskConfirmation}
              bridge={desktopWake}
              name={name}
              dirty={draftName !== name}
            />
          ) : (
            <>
              <small>
                Скажите «{name}, который час?» или назовите имя и произнесите команду в течение 8
                секунд. При скрытии вкладки микрофон отключается. Браузер может передавать звук
                службе распознавания.
              </small>
              <div className={styles.actions}>
                <button
                  type="button"
                  disabled={
                    !available ||
                    linkLost ||
                    !canSend ||
                    busy ||
                    waiting ||
                    listening ||
                    speaking ||
                    confirming ||
                    taskConfirmation !== null ||
                    draftName !== name
                  }
                  onClick={() => {
                    setByName(true);
                    setCall("active");
                    listen(true);
                  }}
                >
                  Ждать обращения
                </button>
              </div>
            </>
          )}
        </details>
      )}
      {pcGoal !== null && projectId && workMode && (
        <section className={styles.activation} aria-label="Поручение на компьютере">
          <label>
            Задача для компьютера
            <textarea
              value={pcGoal}
              readOnly={pcDispatched}
              rows={3}
              maxLength={2000}
              onChange={(e) => setPcGoal(e.target.value)}
            />
          </label>
          <div className={styles.actions}>
            {pcDispatched && (
              <p role="status">
                Проверьте результат в окне Koswork. Остановить работу можно там же. Закрытие этой
                карточки не отменяет задачу.
              </p>
            )}
            <DesktopComputerButton
              goal={pcGoal}
              onDispatch={() => setPcDispatched(true)}
              onReadStatus={(status) => speak(status, status, true)}
              projectId={projectId}
              disabled={
                pcDispatched ||
                !allowCreate ||
                !canSend ||
                busy ||
                !!activeWork ||
                confirming ||
                linkLost ||
                listening ||
                waiting ||
                speaking
              }
            />
            <button
              type="button"
              onClick={() => {
                setPcDispatched(false);
                setPcGoal(null);
                setNotice("");
              }}
            >
              Закрыть поручение
            </button>
          </div>
        </section>
      )}
      <section aria-label="Звонок помощнику" hidden={pcGoal !== null}>
        {call === "idle" && native ? (
          <div className={styles.actions}>
            <button
              type="button"
              disabled={
                nativeState === "loading" ||
                linkLost ||
                !canSend ||
                busy ||
                waiting ||
                speaking ||
                confirming ||
                taskConfirmation !== null
              }
              onClick={() => void beginNative()}
            >
              {nativeState === "loading" ? "Подключение…" : "Позвонить помощнику"}
            </button>
          </div>
        ) : call === "idle" ? (
          <button
            type="button"
            disabled={
              !available ||
              linkLost ||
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
            <p role="status">
              {call === "muted"
                ? "Микрофон выключен"
                : byName
                  ? "Активация по имени · " + name
                  : nativeActive.current && speaking
                    ? "Скажите «Стоп», чтобы прервать ответ"
                    : "Звонок активен"}
            </p>
            <div className={styles.actions}>
              <button
                type="button"
                disabled={linkLost}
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
      {!available && !desktopWake && (
        <p role="status">
          В этой оболочке распознавание речи недоступно. Используйте текстовый чат.
        </p>
      )}
      {!canSend && !busy && <p role="status">Отправьте или очистите черновик перед разговором.</p>}
      {lookupRequest.current && waiting && (
        <button
          type="button"
          onClick={() => {
            cancelLookup();
            setWaiting(false);
            setNotice(checkingFiles ? "Проверка остановлена." : "Поиск остановлен.");
          }}
        >
          {checkingFiles ? "Остановить проверку" : "Остановить поиск"}
        </button>
      )}
      {sources.length > 0 && (
        <section className={styles.activation} aria-label="Результаты поиска">
          <small>Поиск выполнен {searched}</small>
          {sources.map((s, i) => (
            <p key={i}>
              <a href={s.url} target="_blank" rel="noopener noreferrer">
                {s.title}
              </a>
              <small>{s.snippet}</small>
            </p>
          ))}
          <button type="button" onClick={() => setSources([])}>
            Скрыть результаты
          </button>
        </section>
      )}
      <AgendaPanel />
      {alarm && (
        <section aria-label="Таймер помощника">
          <span role="status">
            {alarm.done
              ? "Время вышло."
              : "Таймер до " +
                new Date(alarm.deadline).toLocaleTimeString("ru-RU") +
                " · Пока открыто окно помощника"}
          </span>
          <button
            type="button"
            onClick={() => {
              setAlarm(null);
              setNotice(alarm.done ? "" : "Таймер отменён.");
            }}
          >
            {alarm.done ? "Закрыть таймер" : "Отменить таймер"}
          </button>
        </section>
      )}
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
              disabled={confirming || waiting || !allowCreate || !taskConfirmation.trim()}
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
              <div className={styles.actions}>
                <button
                  type="button"
                  disabled={listening || waiting || busy || confirming}
                  onClick={() => void reportWork("status")}
                >
                  Статус задачи
                </button>
                <button
                  type="button"
                  disabled={listening || waiting || busy || confirming}
                  onClick={() => void reportWork("plan")}
                >
                  План задачи
                </button>
              </div>
              {Boolean(completedFiles?.length) && (
                <button
                  type="button"
                  disabled={listening || waiting || busy || confirming}
                  onClick={() => void speakWorkResult()}
                >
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
      {library && (
        <details
          className={styles.activation}
          open={showBook}
          onToggle={(e) => setShowBook(e.currentTarget.open)}
        >
          <summary>Заметки и свои команды</summary>
          <small>
            Скажите «Запиши заметку купить кофе» или «Запомни команду отдых это таймер на пять
            минут». Записи хранятся на этом устройстве.
          </small>
          {library.book.notes.map((note, i) => (
            <p key={i}>
              {note}{" "}
              <button
                type="button"
                aria-label={"Удалить заметку " + (i + 1)}
                onClick={() => {
                  if (
                    !library.writeBook({
                      ...library.book,
                      notes: library.book.notes.filter((_, n) => n !== i)
                    })
                  )
                    setNotice("Изменения только в памяти.");
                }}
              >
                Удалить
              </button>
            </p>
          ))}
          {library.book.aliases.map((a) => (
            <p key={a.name}>
              «Выполни команду {a.name}» — {a.command}{" "}
              <button
                type="button"
                onClick={() => {
                  if (
                    !library.writeBook({
                      ...library.book,
                      aliases: library.book.aliases.filter((b) => b.name !== a.name)
                    })
                  )
                    setNotice("Изменения только в памяти.");
                }}
              >
                Удалить
              </button>
            </p>
          ))}
        </details>
      )}
      {library?.followup && (
        <details className={styles.activation}>
          <summary>Уведомления Koswork</summary>
          <label>
            <input
              type="checkbox"
              checked={library.followup.enabled}
              onChange={(e) => library.followup?.toggle(e.target.checked)}
            />{" "}
            Сообщать о задачах Koswork
          </label>
          <small>
            Проверим задачи, когда вы вернётесь в Kosmora. На этом устройстве сохранятся
            идентификаторы поручений. Отключение удалит сохранённые для уведомлений идентификаторы.
          </small>
          {library.followup.error && (
            <small role="alert">Не удалось сохранить настройку на устройстве.</small>
          )}
        </details>
      )}
      <VoiceSettings
        owner={ownerScope}
        desktop={!!desktopWake}
        disabled={
          call !== "idle" || nativeState !== "off" || listening || waiting || busy || speaking
        }
        preview={() =>
          speak(
            "Привет! Я " + name + ". Чем могу помочь?",
            "Выберите доступный голос.",
            !!desktopWake
          )
        }
      />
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
        {linkLost && (
          <button type="button" disabled={checkingLink} onClick={() => void recoverLink()}>
            {checkingLink ? "Проверяем соединение…" : "Проверить и восстановить связь"}
          </button>
        )}
        {pcGoal === null && call === "idle" && !listening && !linkLost && (
          <button
            type="button"
            disabled={!available || busy || waiting || confirming}
            onClick={() => listen()}
          >
            <WorkspaceIcon name="microphone" />
            {speaking ? "Прервать и говорить" : "Говорить"}
          </button>
        )}
        {reply && (
          <button
            type="button"
            disabled={linkLost || listening || waiting}
            onClick={() => speak(reply.text)}
          >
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
      {!desktopWake && (
        <small>
          Распознавание и озвучивание выполняет браузер. Для ответа используется выбранная модель
          чата.
        </small>
      )}
    </dialog>
  );
}
