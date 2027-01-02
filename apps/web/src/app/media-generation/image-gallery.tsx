"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CHAT_ATTACHMENT_LIMITS } from "@cosmora/contracts";
import { WorkspaceIcon } from "../workspace-icons";
import { mediaAssetUrl, type MediaJob } from "./media-panel";
import { parseImageGallery, type GalleryImage } from "./image-gallery-response";
import { galleryActionsAvailable } from "./gallery-actions";
import styles from "./image-gallery.module.css";
import { ImageStudioGalleryProjects } from "./image-studio-gallery-projects";
import { ImageStudioCritic } from "./image-studio-critic";
import { ImageStudioHandoff } from "./image-studio-handoff";

const dateLabel = (value: string) =>
  new Date(value).toLocaleString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
const imageLabel = (image: GalleryImage) =>
  image.gallery_title || `Изображение ${image.id.slice(0, 8)}`;

function GalleryPreview({
  image,
  large = false,
  onAvailability
}: {
  image: GalleryImage;
  large?: boolean;
  onAvailability?: (ok: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // A new selection resets availability; the <img> reports the real state.
    setFailed(false);
  }, [image.id]);
  return failed ? (
    <span className={styles.missing} role="status">
      <WorkspaceIcon name="images" />
      <span>Превью недоступно</span>
      <span className={styles.missingDetail}>
        Файл результата отсутствует: скачивание и референс отключены. Удалите запись или создайте
        изображение заново.
      </span>
    </span>
  ) : (
    <img
      src={mediaAssetUrl(image.id)}
      alt={large ? imageLabel(image) : ""}
      loading={large ? "eager" : "lazy"}
      decoding="async"
      onError={() => {
        setFailed(true);
        onAvailability?.(false);
      }}
      onLoad={() => onAvailability?.(true)}
    />
  );
}

export function ImageGallery({
  editingReady,
  onUseImage,
  onCreate
}: {
  editingReady: boolean;
  onUseImage: (job: MediaJob) => void;
  onCreate: () => void;
}) {
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [format, setFormat] = useState("all");
  const [order, setOrder] = useState("newest");
  const [limit, setLimit] = useState(24);
  const [selectedId, setSelectedId] = useState<string>();
  const [availability, setAvailability] = useState<{ id: string; ok: boolean }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const displayed = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("ru");
    return images
      .filter((image) => !favorites || image.gallery_favorite)
      .filter(
        (image) =>
          !term ||
          [imageLabel(image), image.id, dateLabel(image.created_at), image.asset.extension].some(
            (text) => text.toLocaleLowerCase("ru").includes(term)
          )
      )
      .filter((image) => format === "all" || image.asset.extension === format)
      .sort((a, b) => {
        const difference = Date.parse(b.created_at) - Date.parse(a.created_at);
        const stable = difference || b.id.localeCompare(a.id);
        return order === "newest" ? stable : -stable;
      });
  }, [images, format, order, query, favorites]);
  const selectedIndex = displayed.findIndex((image) => image.id === selectedId);
  const selected = displayed[selectedIndex];
  const actionsAvailable = selected
    ? galleryActionsAvailable(selected, availability?.id === selected.id && availability.ok)
    : false;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setImages([]);
    setSelectedId(undefined);
    void fetch("/api/v1/media/gallery", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return parseImageGallery(await response.json());
      })
      .then((items) => {
        if (!controller.signal.aborted) setImages(items);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(
            "Не удалось загрузить галерею. Сохранённые результаты могут быть доступны позже."
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (selected && !element.open) element.showModal();
    if (!selected && element.open) element.close();
  }, [selected]);

  useEffect(() => {
    setDeleting(false);
    setNotice("");
  }, [selectedId]);

  async function change(image: GalleryImage, form: FormData | null) {
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      const field = form?.get("title");
      const title = typeof field === "string" ? field.trim() : "";
      const favorite = form?.has("favorite") ?? false;
      const version = image.gallery_version ?? 0;
      const response = await fetch(
        form ? "/api/v1/media/gallery/" + encodeURIComponent(image.id) : mediaAssetUrl(image.id),
        {
          ...(form
            ? {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title, favorite, expected_version: version })
              }
            : { method: "DELETE" }),
          signal: AbortSignal.timeout(15000)
        }
      );
      if (response.status === 409) {
        setNotice("Изображение уже изменено. Закройте просмотр и обновите галерею.");
        return;
      }
      if (!response.ok) throw Error();
      const data = (await response.json()) as Partial<GalleryImage> & { deleted?: boolean };
      if (!form) {
        if (data.deleted !== true) throw Error();
        setImages((items) => items.filter((i) => i.id !== image.id));
        setSelectedId(undefined);
        return;
      }
      if (
        data.gallery_title !== title ||
        data.gallery_favorite !== favorite ||
        data.gallery_version !== version + 1
      )
        throw Error();
      setImages((items) =>
        items.map((i) =>
          i.id === image.id
            ? {
                ...i,
                gallery_title: title,
                gallery_favorite: favorite,
                gallery_version: version + 1
              }
            : i
        )
      );
      setNotice("Сохранено");
    } catch {
      setNotice("Не удалось подтвердить результат. Закройте просмотр и обновите галерею.");
    } finally {
      setSaving(false);
    }
  }
  const canEdit = Boolean(
    selected &&
    editingReady &&
    ["image/png", "image/jpeg"].includes(selected.asset.mime) &&
    selected.asset.bytes <= CHAT_ATTACHMENT_LIMITS.imageBytes
  );
  const move = (offset: number) => {
    const next = displayed[selectedIndex + offset];
    if (next) setSelectedId(next.id);
  };

  return (
    <section className={styles.gallery} aria-label="Галерея изображений">
      <header className={styles.heading}>
        <div>
          <h3>Ваша галерея</h3>
          <p>Созданные изображения из чатов и Studio. Загруженные референсы сюда не попадают.</p>
        </div>
        <button type="button" disabled={loading} onClick={() => setRevision((value) => value + 1)}>
          <WorkspaceIcon name="repeat" /> Обновить
        </button>
      </header>
      <ImageStudioGalleryProjects editingReady={editingReady} onUseImage={onUseImage} />
      <ImageStudioCritic />
      {loading && (
        <p className={styles.state} role="status">
          Загружаем галерею…
        </p>
      )}
      {error && (
        <div className={styles.state}>
          <p role="alert">{error}</p>
          <button type="button" onClick={() => setRevision((value) => value + 1)}>
            Повторить загрузку
          </button>
        </div>
      )}
      {!loading && !error && images.length === 0 && (
        <div className={styles.state}>
          <WorkspaceIcon name="images" />
          <h4>Первое изображение — впереди</h4>
          <p>После генерации в чате или Studio результат появится здесь.</p>
          <button type="button" onClick={onCreate}>
            Создать изображение
          </button>
        </div>
      )}
      {!loading && !error && images.length > 0 && (
        <>
          <div className={styles.toolbar}>
            <label>
              Поиск в галерее
              <input
                type="search"
                value={query}
                maxLength={120}
                placeholder="Название, дата или ID"
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(24);
                }}
              />
            </label>
            <button
              type="button"
              aria-pressed={favorites}
              onClick={() => {
                setFavorites(!favorites);
                setLimit(24);
              }}
            >
              ★ Избранное
            </button>
            <label>
              Формат
              <select
                aria-label="Формат в галерее"
                value={format}
                onChange={(event) => {
                  setFormat(event.target.value);
                  setLimit(24);
                }}
              >
                <option value="all">Все форматы</option>
                <option value="png">PNG</option>
                <option value="jpg">JPEG</option>
                <option value="webp">WebP</option>
              </select>
            </label>
            <label>
              Порядок
              <select
                aria-label="Порядок в галерее"
                value={order}
                onChange={(event) => {
                  setOrder(event.target.value);
                  setLimit(24);
                }}
              >
                <option value="newest">Сначала новые</option>
                <option value="oldest">Сначала старые</option>
              </select>
            </label>
            <span role="status">
              Показано {Math.min(limit, displayed.length)} из {displayed.length}
            </span>
          </div>
          {displayed.length === 0 && (
            <p className={styles.state}>
              {query.trim() || favorites
                ? "По этим условиям ничего не найдено."
                : "Нет изображений выбранного формата."}
            </p>
          )}
          <ul className={styles.grid}>
            {displayed.slice(0, limit).map((image) => (
              <li key={`${revision}:${image.id}`}>
                <button
                  type="button"
                  className={styles.card}
                  aria-label={`Открыть ${imageLabel(image).toLowerCase()}`}
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    setSelectedId(image.id);
                  }}
                >
                  <span className={styles.thumbnail}>
                    <GalleryPreview image={image} />
                  </span>
                  <span className={styles.caption}>
                    <strong>
                      {image.gallery_favorite ? "★ " : ""}
                      {imageLabel(image)}
                    </strong>
                    <span>{dateLabel(image.created_at)}</span>
                    <span>
                      {image.asset.extension.toUpperCase()}
                      {image.asset.width && image.asset.height
                        ? ` · ${image.asset.width} × ${image.asset.height}`
                        : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {displayed.length > limit && (
            <button
              className={styles.more}
              type="button"
              onClick={() => setLimit((value) => value + 24)}
            >
              Показать ещё
            </button>
          )}
        </>
      )}
      <dialog
        ref={dialog}
        className={styles.viewer}
        aria-labelledby="image-gallery-title"
        onCancel={(e) => (saving ? e.preventDefault() : setSelectedId(undefined))}
        onClose={() => {
          setSelectedId(undefined);
          trigger.current?.focus();
        }}
        onKeyDown={(event) => {
          if (saving || deleting || event.target instanceof HTMLInputElement) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        {selected && (
          <>
            <header className={styles.viewerHeading}>
              <div>
                <h3 id="image-gallery-title">{imageLabel(selected)}</h3>
                <p>{dateLabel(selected.created_at)}</p>
              </div>
              <button
                type="button"
                disabled={saving}
                aria-label="Закрыть просмотр изображения"
                onClick={() => setSelectedId(undefined)}
              >
                <WorkspaceIcon name="close" />
              </button>
            </header>
            <div className={styles.largePreview}>
              <GalleryPreview
                key={selected.id}
                image={selected}
                large
                onAvailability={(ok) => setAvailability({ id: selected.id, ok })}
              />
            </div>
            <div className={styles.viewerActions}>
              <button
                type="button"
                aria-label="Предыдущее изображение"
                disabled={saving || deleting || selectedIndex <= 0}
                onClick={() => move(-1)}
              >
                <WorkspaceIcon name="arrow" className={styles.previous} />
              </button>
              <span>
                {selectedIndex + 1} / {displayed.length}
              </span>
              <button
                type="button"
                aria-label="Следующее изображение"
                disabled={saving || deleting || selectedIndex === displayed.length - 1}
                onClick={() => move(1)}
              >
                <WorkspaceIcon name="arrow" />
              </button>
              <a
                href={actionsAvailable ? `${mediaAssetUrl(selected.id)}?download=1` : undefined}
                aria-disabled={!actionsAvailable}
                onClick={(event) => {
                  if (!actionsAvailable) event.preventDefault();
                }}
              >
                <WorkspaceIcon name="download" /> Скачать {selected.asset.extension.toUpperCase()}
              </a>
              {canEdit && (
                <button
                  type="button"
                  disabled={!actionsAvailable}
                  onClick={() => {
                    dialog.current?.close();
                    onUseImage(selected);
                  }}
                >
                  <WorkspaceIcon name="edit" /> Использовать как референс
                </button>
              )}
            </div>
            <form
              key={"metadata:" + selected.id}
              className={styles.metadata}
              onSubmit={(e) => {
                e.preventDefault();
                if (!deleting) void change(selected, new FormData(e.currentTarget));
              }}
            >
              <label>
                Название изображения
                <input
                  type="text"
                  name="title"
                  defaultValue={selected.gallery_title ?? ""}
                  maxLength={120}
                  placeholder={imageLabel(selected)}
                  disabled={saving || deleting}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  name="favorite"
                  defaultChecked={selected.gallery_favorite}
                  disabled={saving || deleting}
                />{" "}
                В избранном
              </label>
              <button type="submit" disabled={saving || deleting}>
                Сохранить
              </button>
              {selected.source_chat_id && (
                <a href={"/?chat=" + encodeURIComponent(selected.source_chat_id)}>
                  Открыть исходный чат
                </a>
              )}
              {!deleting ? (
                <button type="button" disabled={saving} onClick={() => setDeleting(true)}>
                  Удалить изображение
                </button>
              ) : (
                <div>
                  <p>Оригинал будет удалён из хранилища. Ссылки в чатах перестанут работать.</p>
                  <button type="button" disabled={saving} onClick={() => setDeleting(false)}>
                    Отмена
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void change(selected, null)}
                  >
                    Удалить навсегда
                  </button>
                </div>
              )}
              {notice && <span role="status">{notice}</span>}
            </form>
            <ImageStudioHandoff key={selected.id} job={selected} disabled={!actionsAvailable} />
            <p className={styles.details}>
              {selected.asset.width && selected.asset.height
                ? `${selected.asset.width} × ${selected.asset.height} · `
                : ""}
              {selected.asset.extension.toUpperCase()} ·{" "}
              {(selected.asset.bytes / 1024).toLocaleString("ru-RU", { maximumFractionDigits: 1 })}{" "}
              КБ
            </p>
          </>
        )}
      </dialog>
    </section>
  );
}
