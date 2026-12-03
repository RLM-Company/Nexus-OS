"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  mediaAssetUrl,
  useMediaCapabilities,
  useMediaJob,
  type MediaJob
} from "../media-generation/media-panel";
import styles from "./voice.module.css";
import {
  playBrowserSpeech,
  playRecordedVoice,
  releaseRecordedVoice,
  stopBrowserSpeech
} from "./browser-playback";
import { WorkspaceIcon } from "../workspace-icons";
import { mediaBudgetLabel, mediaBudgetNotice } from "../media-generation/media-budget-status";
import { parseMediaJobListResponse } from "../media-generation/media-job-response";

function audioFormat(job: MediaJob | null): string | undefined {
  const mime = job?.asset?.mime;
  if (mime === "audio/mpeg") return "MP3";
  if (mime === "audio/wav") return "WAV";
  if (mime === "audio/ogg") return "Opus";
}

export function CompactVoicePlayback({ text }: { text: string }) {
  const [available, setAvailable] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => {
    setAvailable("speechSynthesis" in window && "SpeechSynthesisUtterance" in window);
    const stop = () => {
      if (utterance.current) stopBrowserSpeech(utterance.current);
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", stop);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", stop);
      stop();
    };
  }, []);
  const label = speaking ? "Остановить озвучивание" : "Озвучить ответ";
  return (
    <button
      type="button"
      className="message-action"
      aria-label={label}
      title={available ? label : "Озвучивание недоступно в этом браузере"}
      aria-pressed={speaking}
      disabled={!available}
      onClick={() => {
        if (speaking) {
          if (utterance.current) stopBrowserSpeech(utterance.current);
          return;
        }
        utterance.current = playBrowserSpeech(text, {
          onFinish: () => setSpeaking(false)
        });
        setSpeaking(Boolean(utterance.current));
      }}
    >
      <WorkspaceIcon name={speaking ? "stop" : "sound"} />
    </button>
  );
}

function ExpandedPlayback({
  text,
  recoverServerJob = false
}: {
  text: string;
  recoverServerJob?: boolean;
}) {
  const caps = useMediaCapabilities();
  const { job, start, cancel, error, recovering, unknown, historyUnverified, checkUnknown } =
    useMediaJob(recoverServerJob ? "speech" : undefined);
  const [consent, setConsent] = useState(false);
  const [voice, setVoice] = useState("");
  const [speed, setSpeed] = useState(1);
  const [format, setFormat] = useState("mp3");
  const constraints = recoverServerJob ? caps?.speech.constraints : null;
  const resultFormat = audioFormat(job);
  const [speaking, setSpeaking] = useState(false);
  const [browserAvailable, setBrowserAvailable] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const setAudio = useCallback((audio: HTMLAudioElement | null) => {
    if (audioRef.current && audioRef.current !== audio) {
      releaseRecordedVoice(audioRef.current);
      audioRef.current.pause();
    }
    audioRef.current = audio;
  }, []);
  const browserUtterance = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => {
    setBrowserAvailable("speechSynthesis" in window && "SpeechSynthesisUtterance" in window);
    const stop = () => {
      if (browserUtterance.current) stopBrowserSpeech(browserUtterance.current);
      const audio = audioRef.current;
      if (audio) {
        releaseRecordedVoice(audio);
        audio.pause();
      }
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", stop);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", stop);
      stop();
    };
  }, []);
  const play = () => {
    if (!browserAvailable || !text.trim()) return;
    browserUtterance.current = playBrowserSpeech(text, { onFinish: () => setSpeaking(false) });
    setSpeaking(Boolean(browserUtterance.current));
  };
  const stop = () => {
    if (browserUtterance.current) stopBrowserSpeech(browserUtterance.current);
    setSpeaking(false);
    audioRef.current?.pause();
  };
  return (
    <div className={styles.voice}>
      <div className={styles.row}>
        {browserAvailable && (
          <button type="button" disabled={!text.trim()} onClick={speaking ? stop : play}>
            {speaking ? "Остановить" : "Озвучить в браузере"}
          </button>
        )}
        {caps?.speech.ready && (
          <button
            type="button"
            disabled={
              !consent ||
              !text.trim() ||
              text.length > 4096 ||
              Boolean(
                constraints &&
                (speed < constraints.minSpeed ||
                  speed > constraints.maxSpeed ||
                  !constraints.formats.includes(format))
              ) ||
              recovering ||
              historyUnverified ||
              Boolean(job && ["queued", "running"].includes(job.status))
            }
            onClick={() => {
              void start({
                kind: "speech",
                value: text,
                options: constraints ? { ...(voice ? { voice } : {}), speed, format } : undefined
              });
              setConsent(false);
            }}
          >
            Создать {format.toUpperCase()} на сервере
          </button>
        )}
        {job && ["queued", "running"].includes(job.status) && (
          <button type="button" onClick={() => void cancel()}>
            Отменить
          </button>
        )}
        {recoverServerJob && (unknown || historyUnverified) && (
          <button type="button" onClick={() => void checkUnknown()}>
            Проверить историю MP3 без запуска
          </button>
        )}
      </div>
      {text.length > 4096 && (
        <small role="alert">Для MP3 используйте текст не длиннее 4096 символов.</small>
      )}
      {constraints && caps?.speech.ready && (
        <div className={styles.row}>
          <label>
            Голос провайдера
            <select
              value={voice}
              disabled={unknown}
              onChange={(event) => {
                setVoice(event.target.value);
                setConsent(false);
              }}
            >
              <option value="">По умолчанию</option>
              {constraints.voices.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Формат записи
            <select
              value={format}
              disabled={unknown}
              onChange={(event) => {
                setFormat(event.target.value);
                setConsent(false);
              }}
            >
              {constraints.formats.map((option) => (
                <option key={option} value={option}>
                  {option.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            Скорость озвучивания
            <input
              type="number"
              min={constraints.minSpeed}
              max={constraints.maxSpeed}
              step={0.05}
              value={speed}
              disabled={unknown}
              onChange={(event) => {
                setSpeed(event.target.valueAsNumber || 1);
                setConsent(false);
              }}
            />
          </label>
        </div>
      )}
      {caps?.speech.ready ? (
        <label className={styles.consent}>
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
          />
          Разрешаю этот платный вызов. Цена заранее неизвестна.
        </label>
      ) : (
        <small>
          Серверная озвучка не подключена. Браузерный голос доступен только в совместимых браузерах;
          он не сохраняет MP3.
        </small>
      )}
      {recoverServerJob && unknown && (
        <small role="alert">
          Предыдущая озвучка могла быть запущена. Новый платный запрос автоматически не
          отправляется: проверьте историю.
        </small>
      )}
      {recoverServerJob && historyUnverified && (
        <small role="alert">
          История MP3 пока недоступна. Платный запуск заблокирован до успешной проверки.
        </small>
      )}
      {recoverServerJob && recovering && <small role="status">Проверяем историю MP3…</small>}
      {job && (
        <small role="status">
          Статус{" "}
          {resultFormat ??
            (typeof job.parameters?.format === "string"
              ? job.parameters.format.toUpperCase()
              : "MP3")}
          : {job.status}
          {job.error_code ? ` · ${job.error_code}` : ""}
        </small>
      )}
      {mediaBudgetNotice(job?.budget_state) && (
        <small role={job?.budget_state === "uncertain" ? "alert" : "status"}>
          {mediaBudgetNotice(job?.budget_state)}
        </small>
      )}
      {job?.status === "done" && resultFormat && (
        <>
          <audio
            ref={setAudio}
            controls
            preload="none"
            src={mediaAssetUrl(job.id)}
            onPlay={(event) => playRecordedVoice(event.currentTarget)}
            onPause={(event) => releaseRecordedVoice(event.currentTarget)}
            onEnded={(event) => releaseRecordedVoice(event.currentTarget)}
          >
            Браузер не поддерживает аудио.
          </audio>
          <div className={styles.row}>
            <button type="button" onClick={stop}>
              Стоп
            </button>
            <a href={`${mediaAssetUrl(job.id)}?download=1`}>Скачать {resultFormat}</a>
          </div>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
export function VoicePlayback({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className={styles.playback}>
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
      >
        Голос {expanded ? "−" : "+"}
      </button>
      {expanded && <ExpandedPlayback text={text} />}
    </div>
  );
}

function SavedSpeech() {
  const [items, setItems] = useState<MediaJob[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [actionError, setActionError] = useState("");
  const [loading, setLoading] = useState(true);
  const [historyRevision, setHistoryRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/v1/media/jobs", { cache: "no-store" });
        if (!response.ok) throw new Error("Failed to fetch owner's speech jobs");
        const items = parseMediaJobListResponse(await response.json());
        if (active) {
          setItems(items.filter((item) => item.kind === "speech").slice(0, 20));
          setHistoryError("");
        }
      } catch {
        if (active) {
          // Do not keep another owner's cached rows visible after an unverified refresh.
          setItems([]);
          setHistoryError("Не удалось загрузить историю MP3. Это не значит, что записей нет.");
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [historyRevision]);
  const remove = async (id: string) => {
    if (!window.confirm("Удалить MP3 и запись истории? Учёт расходов не удаляется.")) return;
    try {
      const response = await fetch(`/api/v1/media/assets/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
      if (!response.ok) throw new Error();
      setItems((list) => list.filter((entry) => entry.id !== id));
    } catch {
      window.alert("Не удалось удалить запись.");
    }
  };
  return (
    <div className={styles.saved}>
      <h4>Сохранённые озвучивания</h4>
      {loading && <small role="status">Загружаем историю MP3…</small>}
      {historyError && <small role="alert">{historyError}</small>}
      {actionError && <small role="alert">{actionError}</small>}
      <button type="button" onClick={() => setHistoryRevision((value) => value + 1)}>
        Обновить историю MP3
      </button>
      {!loading && !historyError && items.length === 0 && (
        <small>Сохранённых записей пока нет.</small>
      )}
      {items.map((item) => (
        <div key={item.id} className={styles.voice}>
          <small>
            {new Date(item.created_at).toLocaleString("ru")} · {item.status}
            {mediaBudgetLabel(item.budget_state) ? ` · ${mediaBudgetLabel(item.budget_state)}` : ""}
          </small>
          {item.status === "done" && audioFormat(item) && (
            <>
              <audio controls preload="none" src={mediaAssetUrl(item.id)} />
              <a href={`${mediaAssetUrl(item.id)}?download=1`}>Скачать {audioFormat(item)}</a>
            </>
          )}
          {["queued", "running"].includes(item.status) && (
            <button
              type="button"
              onClick={() => {
                void fetch(`/api/v1/media/jobs/${encodeURIComponent(item.id)}`, {
                  method: "DELETE"
                })
                  .then((response) => {
                    if (!response.ok) throw new Error("Cancellation failed");
                    setActionError("");
                    setItems((list) =>
                      list.map((entry) =>
                        entry.id === item.id ? { ...entry, status: "cancelled" } : entry
                      )
                    );
                  })
                  .catch(() => {
                    setActionError("Не удалось подтвердить отмену MP3. Проверьте статус задачи.");
                  });
              }}
            >
              Отменить
            </button>
          )}
          <button type="button" onClick={() => void remove(item.id)}>
            Удалить
          </button>
        </div>
      ))}
    </div>
  );
}

export function SpeechStudio() {
  const [text, setText] = useState("");
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("kosmora:media:speech-draft.v1");
      if (saved && saved.length <= 4096) setText(saved);
    } catch {
      /* Local text remains editable when session storage is disabled. */
    }
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    try {
      sessionStorage.setItem("kosmora:media:speech-draft.v1", text);
    } catch {
      /* No paid request is issued by saving a local draft. */
    }
  }, [hydrated, text]);
  return (
    <section className={styles.studio}>
      <h3>Озвучивание текста</h3>
      <p>
        Проверяйте голос на готовом тексте. Браузер может озвучить бесплатно; сервер сохраняет
        запись в формате, который объявляет подключённый провайдер.
      </p>
      <label>
        Текст для озвучивания
        <textarea
          value={text}
          disabled={!hydrated}
          maxLength={4096}
          rows={5}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <ExpandedPlayback text={text.trim()} recoverServerJob />
      <SavedSpeech />
    </section>
  );
}
