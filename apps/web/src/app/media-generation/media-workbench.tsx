"use client";
import { ComposerSourcePicker, composerFile, type ComposerSources } from "../composer-handoff";
import { STUDIO_MEDIA_PREFIX } from "../studio-agent-drafts";
import { ImageBoard } from "./image-board";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAT_ATTACHMENT_LIMITS, type ChatImageAttachment } from "@cosmora/contracts";
import { imageDimensions } from "@cosmora/contracts/chat-attachments";
import { prepareChatImage } from "../prepare-chat-image";
import { WorkspaceIcon } from "../workspace-icons";
import {
  MediaGenerationPanel,
  mediaAssetUrl,
  useMediaCapabilities,
  type MediaJob
} from "./media-panel";
import { IMAGE_SIZE_FOR_RATIO, resolveImageOptions } from "./media-image-options";
import { SpeechStudio } from "../voice/voice-playback";
import { CreativeMediaPanel } from "./creative-media-panel";
import { TranscriptionPanel } from "./transcription-panel";
import { VideoStoryboard } from "./video-storyboard";
import { ImageGallery } from "./image-gallery";
import { ImageStudioBatchPanel } from "./image-studio-batch-panel";
import { ImageStudioLibrary, type StudioProfile } from "./image-studio-library";
import { ImageStudioWorkBrief } from "./image-studio-work-brief";
import { ImageStudioPromptAssistant } from "./image-studio-prompt-assistant";
import { ImageStudioMaskCanvas } from "./image-studio-mask-canvas";
import { ImageStudioTransformPanel, type ExpandedDraft } from "./image-studio-transform-panel";
import type { ImageRatio } from "./media-image-options";
import styles from "./media-workbench.module.css";

type Reference = ChatImageAttachment & { id: string; url: string };
import { StudioCover } from "../studio-cover";
export function MediaWorkbench({
  surface,
  draftScope,
  composerSources,
  initialGallery = false
}: {
  initialGallery?: boolean;
  draftScope: string | null;
  composerSources?: ComposerSources;
  surface: "images" | "video" | "sound" | "music";
}) {
  const video = surface === "video";
  const [gallery, setGallery] = useState(initialGallery && surface === "images");
  const [section, setSection] = useState<"create" | "edit" | "profiles">("create");
  const navigation = useRef(false);
  const editSection = useRef<HTMLDivElement>(null);
  const profileSection = useRef<HTMLDivElement>(null);
  const navigate = (next: "create" | "edit" | "profiles") => {
    navigation.current = true;
    setGallery(false);
    setSection(next);
  };
  useEffect(() => {
    if (gallery || !navigation.current) return;
    navigation.current = false;
    const target =
      section === "edit"
        ? editSection.current
        : section === "profiles"
          ? profileSection.current
          : null;
    if (!target) return;
    const details = target.querySelector("details");
    if (details) details.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }, [gallery, section]);
  const [studioProfile, setStudioProfile] = useState<StudioProfile | null>(null);
  const [prompt, setPrompt] = useState("");
  const [beforeSample, rememberPrompt] = useState<string | null>(null);
  const sample = (next: string) => {
    if (next === prompt) return;
    rememberPrompt(prompt);
    setPrompt(next);
  };
  const [ratio, setRatio] = useState("1:1");
  const [quality, setQuality] = useState("low");
  const [format, setFormat] = useState("png");
  const capabilities = useMediaCapabilities();
  const [style, setStyle] = useState("Авто");
  const [duration, setDuration] = useState("5");
  const [clipScene, setClipScene] = useState<{
    id: string;
    version: number;
    prompt: string;
    seconds: number;
  }>();
  const [source, setSource] = useState<{ id: string; name: string; mime?: string | undefined }>();
  const sourceId = source?.id;
  const [references, setReferences] = useState<Reference[]>([]);
  const refs = useRef<Reference[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const maskInput = useRef<HTMLInputElement>(null);
  const [mask, setMask] = useState<{
    sourceId: string;
    name: string;
    base64: string;
    sourceHash: string;
  }>();
  const firstReference = references[0];
  const maskSourceId = sourceId ?? firstReference?.id;
  const maskSourceMime = source?.mime ?? firstReference?.media_type;
  const activeMask = mask?.sourceId === maskSourceId ? mask : undefined;
  const epoch = useRef(0);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const draftKey = draftScope ? STUDIO_MEDIA_PREFIX + draftScope : null;
  useLayoutEffect(() => {
    try {
      const raw = draftKey && sessionStorage.getItem(draftKey);
      const saved: unknown = raw && raw.length < 12000 ? JSON.parse(raw) : null;
      if (saved && typeof saved === "object") {
        const value = saved as Record<string, unknown>;
        if (typeof value.prompt === "string" && value.prompt.length <= 1800)
          setPrompt(value.prompt);
        if (typeof value.ratio === "string" && ["1:1", "3:2", "2:3"].includes(value.ratio))
          setRatio(value.ratio);
        if (
          typeof value.style === "string" &&
          [
            "Авто",
            "Фотореализм",
            "Иллюстрация",
            "Кино",
            "Минимализм",
            "Аниме",
            "3D",
            "Акварель",
            "Редакционный"
          ].includes(value.style)
        )
          setStyle(value.style);
        if (typeof value.duration === "string" && ["5", "10", "15"].includes(value.duration))
          setDuration(value.duration);
        if (
          typeof value.quality === "string" &&
          ["low", "medium", "high", "auto"].includes(value.quality)
        )
          setQuality(value.quality);
        if (typeof value.format === "string" && ["png", "jpeg", "webp"].includes(value.format))
          setFormat(value.format);
      }
    } catch {
      /* The workspace also works when browser storage is unavailable. */
    }
    setHydrated(true);
  }, [draftKey]);
  useLayoutEffect(() => {
    if (!hydrated || !draftKey) return;
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({ prompt, ratio, style, duration, quality, format })
      );
    } catch {
      /* No generation or network request is triggered by saving a local draft. */
    }
  }, [draftKey, hydrated, prompt, ratio, style, duration, quality, format]);
  useEffect(
    () => () => {
      epoch.current++;
      refs.current.forEach((file) => URL.revokeObjectURL(file.url));
    },
    []
  );
  const read = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const sequence = ++epoch.current;
      setError("");
      setReading(true);
      try {
        if (files.length + refs.current.length + Number(Boolean(sourceId)) > 2)
          throw new Error("Можно добавить до двух референсов.");
        const prepared = await Promise.all(files.map((file) => prepareChatImage(file)));
        if (sequence !== epoch.current) return;
        const added = prepared.map((file) => ({
          ...file,
          id: crypto.randomUUID(),
          url: URL.createObjectURL(
            new Blob(
              [Uint8Array.from(atob(file.data_base64), (character) => character.charCodeAt(0))],
              { type: file.media_type }
            )
          )
        }));
        refs.current = [...refs.current, ...added];
        setReferences(refs.current);
      } catch (cause) {
        if (sequence === epoch.current)
          setError(cause instanceof Error ? cause.message : "Не удалось прочитать референсы.");
      } finally {
        if (sequence === epoch.current) setReading(false);
      }
    },
    [sourceId]
  );
  const readMask = async (file: File) => {
    const reference = refs.current[0];
    if (
      !maskSourceId ||
      maskSourceMime !== "image/png" ||
      !capabilities?.image_region_editing?.ready
    )
      return;
    const sequence = ++epoch.current;
    setError("");
    setMask(undefined);
    setReading(true);
    try {
      if (!file.name.toLowerCase().endsWith(".png") || !file.size || file.size > 1_500_000)
        throw new Error("Выберите PNG-маску до 1,5 МБ.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const size = imageDimensions(bytes, "image/png");
      let sourceBytes: Uint8Array<ArrayBuffer>;
      if (sourceId) {
        const response = await fetch(mediaAssetUrl(sourceId), {
          cache: "no-store",
          signal: AbortSignal.timeout(8000)
        });
        if (!response.ok || response.headers.get("content-type") !== "image/png")
          throw new Error("Исходный PNG недоступен. Выберите его снова.");
        sourceBytes = new Uint8Array(await response.arrayBuffer());
      } else {
        sourceBytes = Uint8Array.from(atob(reference!.data_base64), (char) => char.charCodeAt(0));
      }
      const sourceSize = imageDimensions(sourceBytes, "image/png");
      if (
        !size ||
        !sourceSize ||
        size.width !== sourceSize.width ||
        size.height !== sourceSize.height
      )
        throw new Error("Размер маски должен совпадать с размером подготовленного PNG-референса.");
      if (bytes[25] !== 4 && bytes[25] !== 6) throw new Error("В маске нужен альфа-канал PNG.");
      let raw = "";
      for (let offset = 0; offset < bytes.length; offset += 8192)
        raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      const digest = await crypto.subtle.digest("SHA-256", sourceBytes);
      const sourceHash = Array.from(new Uint8Array(digest), (value) =>
        value.toString(16).padStart(2, "0")
      ).join("");
      if (sequence === epoch.current && (sourceId || refs.current[0]?.id === maskSourceId))
        setMask({ sourceId: maskSourceId, name: file.name, base64: btoa(raw), sourceHash });
    } catch (cause) {
      if (sequence === epoch.current)
        setError(cause instanceof Error ? cause.message : "Не удалось прочитать маску.");
    } finally {
      if (sequence === epoch.current) setReading(false);
    }
  };
  const applyExpanded = (draft: ExpandedDraft, nextRatio: ImageRatio) => {
    epoch.current++;
    refs.current.forEach((file) => URL.revokeObjectURL(file.url));
    const id = crypto.randomUUID();
    const reference = { ...draft.reference, id, url: URL.createObjectURL(draft.blob) };
    refs.current = [reference];
    setReferences([reference]);
    setSource(undefined);
    setStudioProfile(null);
    setMask({
      sourceId: id,
      name: "expanded-mask.png",
      base64: draft.mask,
      sourceHash: draft.sourceHash
    });
    setRatio(nextRatio);
    setReading(false);
    setError("");
    setPrompt((old) =>
      old.trim()
        ? old
        : "Продолжи фон и окружение в выделенных краевых областях, сохрани центральный сюжет."
    );
  };
  const selectSource = useCallback((job: MediaJob) => {
    setStudioProfile(null);
    setSection("edit");
    epoch.current++;
    refs.current.forEach((file) => URL.revokeObjectURL(file.url));
    refs.current = [];
    setReferences([]);
    setMask(undefined);
    setReading(false);
    setError("");
    setSource({
      id: job.id,
      mime: job.asset?.mime,
      name: `kosmora-${job.id}.${job.asset?.mime === "image/jpeg" ? "jpg" : "png"}`
    });
  }, []);
  useEffect(() => {
    if (surface !== "images" || capabilities?.image_editing?.ready !== true) return;
    const id = new URLSearchParams(window.location.search).get("reference");
    if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return;
    const controller = new AbortController();
    void fetch(`/api/v1/media/jobs/${id}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const job = (await response.json()) as MediaJob;
        if (
          job.kind !== "image" ||
          job.status !== "done" ||
          !["image/png", "image/jpeg"].includes(job.asset?.mime ?? "") ||
          (job.asset?.bytes ?? Infinity) > CHAT_ATTACHMENT_LIMITS.imageBytes
        )
          throw Error();
        if (job.id !== id) throw Error();
        if (!controller.signal.aborted) selectSource(job);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Исходное изображение недоступно для правки.");
      });
    return () => controller.abort();
  }, [surface, capabilities?.image_editing?.ready, selectSource]);
  if (surface === "music")
    return (
      <section className={styles.workbench}>
        <header className={styles.header}>
          <span>
            <WorkspaceIcon name="sound" />
            Kosmora Studio
          </span>
          <h2>Music</h2>
          <p>Создавайте и сохраняйте композиции по описанию.</p>
        </header>
        <CreativeMediaPanel kind="music" capability={capabilities?.music_generation} />
      </section>
    );
  if (surface === "sound")
    return (
      <section className={styles.workbench}>
        <header className={styles.header}>
          <span>
            <WorkspaceIcon name="sound" />
            Kosmora Studio
          </span>
          <h2>Sound</h2>
          <p>Озвучивание текста, прослушивание и сохранённые записи.</p>
        </header>
        {capabilities?.speech.ready && (
          <p className={styles.hint}>
            Команда в чате: <code>/studio speech --paid: текст для озвучки</code>
          </p>
        )}
        <SpeechStudio />
        <CreativeMediaPanel kind="sfx" capability={capabilities?.sound_effects} />
        <TranscriptionPanel ready={capabilities?.transcription.ready === true} />
      </section>
    );
  const imageConstraints = capabilities?.image_generation.constraints;
  const imageOptions = resolveImageOptions(imageConstraints, {
    aspect_ratio: ratio,
    quality,
    format
  });
  const blocked = reading
    ? "Проверяем референсы…"
    : !video && !imageOptions
      ? "Сервер не объявил доступные параметры изображения. Запуск заблокирован."
      : undefined;
  const description = !prompt.trim()
    ? ""
    : style === "Авто"
      ? prompt
      : `${prompt}\nСтиль: ${style}.`;
  return (
    <section className={styles.workbench}>
      <header className={styles.header}>
        <span>
          <WorkspaceIcon name={surface} />
          Kosmora Studio
        </span>
        <h2>{video ? "Создание видео" : "Создание изображений"}</h2>
        <p>
          {video
            ? "Видеопровайдер не подключён. Составьте текстовую раскадровку из нескольких сцен."
            : "Создавайте изображения по описанию, сохраняйте результат и возвращайтесь к нему в галерее."}
        </p>
      </header>
      {!video && (
        <div className={styles.views} role="group" aria-label="Раздел изображений">
          <button
            type="button"
            aria-pressed={!gallery && section === "create"}
            onClick={() => navigate("create")}
          >
            <WorkspaceIcon name="plus" /> Создать
          </button>
          <button
            type="button"
            aria-pressed={!gallery && section === "edit"}
            onClick={() => navigate("edit")}
          >
            Редактор
          </button>
          <button
            type="button"
            aria-pressed={!gallery && section === "profiles"}
            onClick={() => navigate("profiles")}
          >
            Персонажи и стили
          </button>
          <button type="button" aria-pressed={gallery} onClick={() => setGallery(true)}>
            <WorkspaceIcon name="images" /> Галерея
          </button>
        </div>
      )}
      {gallery && !video ? (
        <ImageGallery
          editingReady={capabilities?.image_editing?.ready === true}
          onCreate={() => setGallery(false)}
          onUseImage={(job) => {
            selectSource(job);
            setGallery(false);
          }}
        />
      ) : (
        <div className={styles.layout} data-image-layout>
          <section className={styles.controls} aria-label="Параметры генерации">
            {composerSources && (
              <ComposerSourcePicker
                sources={composerSources}
                target={video ? "video" : "images"}
                disabled={!hydrated || reading}
                onPick={(item) => {
                  if ("content" in item) {
                    const next = prompt ? prompt + "\n\n" + item.content : item.content;
                    if (next.length > 1800) {
                      setError(
                        "Описание вместе с текстом из чата превышает 1 800 символов. Сократите текст в чате."
                      );
                      return;
                    }
                    setError("");
                    rememberPrompt(null);
                    setPrompt(next);
                  } else if (!video) {
                    void read([composerFile(item)]);
                  }
                }}
              />
            )}
            {error && <p role="alert">{error}</p>}
            <label className={styles.field}>
              {video ? "Описание сцены" : "Описание изображения"}
              <textarea
                aria-label={video ? "Описание сцены" : "Описание изображения"}
                rows={5}
                maxLength={1800}
                disabled={!hydrated}
                value={prompt}
                placeholder={
                  video
                    ? "Что происходит в кадре, как движется камера…"
                    : "Что изобразить: объект, окружение, свет, настроение…"
                }
                onChange={(event) => {
                  rememberPrompt(null);
                  setPrompt(event.target.value);
                }}
              />
            </label>
            {!video && (
              <div className="prompt26">
                {beforeSample !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      setPrompt(beforeSample);
                      rememberPrompt(null);
                    }}
                  >
                    <WorkspaceIcon name="repeat" />
                    Вернуть описание
                  </button>
                )}
                <small>{prompt.length} / 1800</small>
              </div>
            )}
            {!video && <ImageStudioWorkBrief onApply={setPrompt} />}
            {!video && studioProfile && (
              <p role="status">
                Профиль: {studioProfile.name} · v{studioProfile.version}
              </p>
            )}
            {!video && capabilities?.image_generation && (
              <p>
                Модель: {capabilities.image_generation.model ?? "не подключена"} ·{" "}
                {capabilities.image_generation.ready ? "доступна" : "недоступна"}
              </p>
            )}
            {!video && (
              <ImageStudioPromptAssistant
                prompt={prompt}
                disabled={!hydrated || reading}
                onApply={setPrompt}
              />
            )}
            {!video && (
              <div className={styles.presets} aria-label="Готовые запросы">
                {[
                  [
                    "Постер",
                    "Минималистичный чёрно-белый постер: космонавт среди архитектурных форм, выразительный свет, без текста"
                  ],
                  [
                    "Предметная съёмка",
                    "Студийная предметная фотография чёрных наушников на белом фоне, мягкий боковой свет, реалистичные материалы"
                  ],
                  [
                    "Иллюстрация",
                    "Лаконичная изометрическая иллюстрация рабочего пространства будущего, монохромная палитра, чистые линии"
                  ]
                ].map(([name, value]) => (
                  <button
                    type="button"
                    key={name}
                    disabled={!hydrated}
                    onClick={() => sample(value!)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
            {!video && (
              <div ref={editSection} tabIndex={-1} className={styles.references}>
                <div className={styles.sectionTitle}>
                  <h3>Референсы</h3>
                  <span>{references.length + Number(Boolean(sourceId))} / 2</span>
                </div>
                <input
                  ref={input}
                  type="file"
                  accept="image/png,image/jpeg"
                  multiple
                  hidden
                  aria-label="Файлы референсов"
                  onChange={(event) => {
                    void read(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />
                <button
                  className={styles.upload}
                  type="button"
                  disabled={reading || references.length + Number(Boolean(sourceId)) >= 2}
                  onClick={() => input.current?.click()}
                >
                  <WorkspaceIcon name="paperclip" />
                  {reading ? "Проверяем…" : "Добавить референсы"}
                  <small>PNG, JPEG · до 20 МБ</small>
                </button>
                {capabilities?.image_region_editing?.ready && (
                  <>
                    <input
                      ref={maskInput}
                      type="file"
                      accept="image/png"
                      hidden
                      aria-label="PNG-маска"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void readMask(file);
                        event.target.value = "";
                      }}
                    />
                    <button
                      className={styles.upload}
                      type="button"
                      disabled={reading || maskSourceMime !== "image/png"}
                      onClick={() => maskInput.current?.click()}
                    >
                      <WorkspaceIcon name="images" />
                      {activeMask ? "Заменить маску" : "Добавить маску"}
                      <small>PNG с альфа-каналом · размер как у первого PNG-референса</small>
                    </button>
                    {maskSourceId &&
                      maskSourceMime === "image/png" &&
                      (sourceId || firstReference) && (
                        <ImageStudioMaskCanvas
                          key={maskSourceId}
                          src={sourceId ? mediaAssetUrl(sourceId) : firstReference!.url}
                          disabled={reading || Boolean(studioProfile)}
                          onMask={(file) => void readMask(file)}
                        />
                      )}
                    {activeMask && (
                      <button type="button" onClick={() => setMask(undefined)}>
                        Убрать маску {activeMask.name}
                      </button>
                    )}
                  </>
                )}
                {source && (
                  <div>
                    <img src={mediaAssetUrl(source.id)} alt="Исходник для правки" width={96} />
                    <button
                      type="button"
                      aria-label={`Убрать референс ${source.name}`}
                      onClick={() => {
                        epoch.current++;
                        setMask(undefined);
                        setReading(false);
                        setSource(undefined);
                      }}
                    >
                      Убрать исходник
                    </button>
                  </div>
                )}
                {references.length > 0 && (
                  <div className={styles.thumbnails}>
                    {references.map((file) => (
                      <figure key={file.id}>
                        {/* References leave the browser only after an explicit generation click. */}
                        <img src={file.url} alt={file.name} />
                        <figcaption title={file.name}>{file.name}</figcaption>
                        <button
                          type="button"
                          aria-label={`Убрать референс ${file.name}`}
                          onClick={() => {
                            if (file.id === refs.current[0]?.id) {
                              epoch.current++;
                              setReading(false);
                              setMask(undefined);
                            }
                            URL.revokeObjectURL(file.url);
                            refs.current = refs.current.filter((item) => item.id !== file.id);
                            setReferences(refs.current);
                          }}
                        >
                          <WorkspaceIcon name="close" />
                        </button>
                      </figure>
                    ))}
                  </div>
                )}
                {maskSourceId &&
                  (maskSourceMime === "image/png" || maskSourceMime === "image/jpeg") &&
                  (sourceId || firstReference) && (
                    <ImageStudioTransformPanel
                      key={maskSourceId}
                      src={sourceId ? mediaAssetUrl(sourceId) : firstReference!.url}
                      mime={maskSourceMime}
                      canExpand={
                        capabilities?.image_region_editing?.ready === true && !studioProfile
                      }
                      disabled={reading}
                      onExpand={applyExpanded}
                    />
                  )}
                <p className={styles.hint}>
                  {capabilities?.image_editing?.ready === true
                    ? "Референсы передаются только после явного запуска редактирования; исходные файлы остаются у вас."
                    : "Можно кадрировать и скачать файл. ИИ-редактирование пока недоступно."}
                </p>
              </div>
            )}
            {!video && imageOptions && imageConstraints && (
              <>
                <fieldset className={styles.ratios}>
                  <legend>Соотношение сторон</legend>
                  <div>
                    {imageConstraints.aspectRatios.map((value) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={imageOptions.aspect_ratio === value}
                        onClick={() => setRatio(value)}
                      >
                        {value} · {IMAGE_SIZE_FOR_RATIO[value].replace("x", " × ")}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <label className={styles.field}>
                  Качество
                  <select
                    aria-label="Качество изображения"
                    value={imageOptions.quality}
                    onChange={(event) => setQuality(event.target.value)}
                  >
                    {imageConstraints.qualities.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Формат результата
                  <select
                    aria-label="Формат результата"
                    value={imageOptions.format}
                    onChange={(event) => setFormat(event.target.value)}
                  >
                    {imageConstraints.formats.map((value) => (
                      <option key={value} value={value}>
                        {value.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!video && (
              <label className={styles.field}>
                Стиль
                <select
                  aria-label="Стиль"
                  value={style}
                  onChange={(event) => setStyle(event.target.value)}
                >
                  {[
                    "Авто",
                    "Фотореализм",
                    "Иллюстрация",
                    "Кино",
                    "Минимализм",
                    "Аниме",
                    "3D",
                    "Акварель",
                    "Редакционный"
                  ].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            )}
            {video && (
              <label className={styles.field}>
                Длительность
                <select
                  aria-label="Длительность"
                  value={duration}
                  onChange={(event) => setDuration(event.target.value)}
                >
                  <option value="5">5 секунд</option>
                  <option value="10">10 секунд</option>
                  <option value="15">15 секунд</option>
                </select>
              </label>
            )}
            <p className={styles.hint}>
              {video
                ? capabilities?.video_generation?.ready
                  ? "Создайте клип из текста черновика или сохранённой сцены. Подключённый маршрут принимает текст."
                  : "Видеогенерация не подключена. Черновик не запускает провайдера."
                : imageOptions
                  ? `Маршрут: ${imageOptions.format.toUpperCase()} · ${IMAGE_SIZE_FOR_RATIO[imageOptions.aspect_ratio].replace("x", " × ")}. Стиль передаётся в описании.`
                  : "Параметры появятся только после подтверждения от API."}
            </p>
          </section>
          <section className={styles.result} aria-label="Результат генерации">
            {!video && firstReference && (
              <ImageBoard
                key={firstReference.url}
                url={firstReference.url}
                attach={
                  !reading && !sourceId && references.length === 1
                    ? (file) => void read([file])
                    : undefined
                }
              />
            )}
            {!video && !firstReference && !prompt && (
              <div className="studio-samples" aria-label="Идеи для изображения">
                {(
                  [
                    [
                      "Архитектура",
                      0,
                      "Архитектурная съёмка виллы из светлого бетона в лучах закатного солнца, длинные тени, крупный план фасада, плёночная фактура"
                    ],
                    [
                      "Абстракция",
                      1,
                      "Объёмная волна из сотен переливающихся стеклянных нитей, лимонно-зелёные и сиреневые блики на тёмном фоне"
                    ],
                    [
                      "Ландшафт",
                      2,
                      "Горные хребты Алтая на закате, тёплая охра, дымка и тёмные силуэты на переднем плане, шелкография"
                    ]
                  ] as const
                ).map(([label, scene, value]) => (
                  <button
                    type="button"
                    key={label}
                    disabled={!hydrated}
                    onClick={() => {
                      sample(value);
                      document
                        .querySelector<HTMLTextAreaElement>('[aria-label="Описание изображения"]')
                        ?.focus();
                    }}
                  >
                    <StudioCover scene={scene} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            )}
            {video ? (
              <>
                <VideoStoryboard
                  description={prompt}
                  duration={duration}
                  assembly={capabilities?.video_assembly}
                  onSelect={(next, seconds) => {
                    setPrompt(next);
                    setDuration(seconds);
                    setClipScene(undefined);
                  }}
                  {...(capabilities?.video_generation?.ready
                    ? {
                        onSelectClip: (
                          scene: { id: string; version: number },
                          next: string,
                          seconds: number
                        ) => setClipScene({ ...scene, prompt: next, seconds })
                      }
                    : {})}
                />
                {clipScene && (
                  <button type="button" onClick={() => setClipScene(undefined)}>
                    Использовать текущий черновик для клипа
                  </button>
                )}
                <CreativeMediaPanel
                  kind="video"
                  capability={capabilities?.video_generation}
                  clip={
                    clipScene
                      ? {
                          prompt: clipScene.prompt,
                          seconds: clipScene.seconds,
                          scene: { id: clipScene.id, version: clipScene.version }
                        }
                      : { prompt, seconds: Number(duration) }
                  }
                />
              </>
            ) : (
              <>
                <div ref={profileSection} tabIndex={-1}>
                  <ImageStudioLibrary
                    selected={studioProfile}
                    onSelect={setStudioProfile}
                    onUseReference={(file) => void read([file])}
                    disabled={!hydrated || reading}
                  />
                </div>
                <ImageStudioBatchPanel
                  profile={studioProfile}
                  prompt={description}
                  options={imageOptions}
                  references={references.map(({ kind, name, media_type, data_base64 }) => ({
                    kind,
                    name,
                    media_type,
                    data_base64
                  }))}
                  sourceId={sourceId}
                  maskBase64={activeMask?.base64}
                  maskSourceHash={activeMask?.sourceHash}
                  disabled={
                    Boolean(blocked) ||
                    !hydrated ||
                    Boolean(
                      (sourceId || references.length || studioProfile) &&
                      capabilities?.image_editing?.ready !== true
                    ) ||
                    Boolean(studioProfile && (sourceId || references.length || activeMask))
                  }
                  onUseResult={selectSource}
                />
                <MediaGenerationPanel
                  prompt={description}
                  blockedReason={
                    studioProfile
                      ? "Активен профиль Image Studio. Используйте пакетный режим (от одного изображения) или отключите профиль."
                      : blocked
                  }
                  references={references.map(({ kind, name, media_type, data_base64 }) => ({
                    kind,
                    name,
                    media_type,
                    data_base64
                  }))}
                  onUseResult={selectSource}
                  sourceId={sourceId}
                  maskBase64={activeMask?.base64}
                  maskSourceHash={activeMask?.sourceHash}
                  onRestoreParameters={(saved) => {
                    setRatio(saved.aspect_ratio);
                    setQuality(saved.quality);
                    setFormat(saved.format);
                  }}
                  capabilities={capabilities}
                  options={imageOptions}
                />
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
