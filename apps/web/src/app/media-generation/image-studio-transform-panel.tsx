"use client";
import { useEffect, useRef, useState } from "react";
import type { ImageRatio } from "./media-image-options";
import { expandImageDraft, resizeImageLocally } from "./image-studio-transforms";
import styles from "./media-workbench.module.css";

export type ExpandedDraft = Awaited<ReturnType<typeof expandImageDraft>>;
export function ImageStudioTransformPanel({
  src,
  mime,
  canExpand,
  disabled,
  onExpand
}: {
  src: string;
  mime: "image/png" | "image/jpeg";
  canExpand: boolean;
  disabled: boolean;
  onExpand: (draft: ExpandedDraft, ratio: ImageRatio) => void;
}) {
  const [ratio, setRatio] = useState<ImageRatio>("3:2");
  const [factor, setFactor] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{
    draft: ExpandedDraft;
    ratio: ImageRatio;
    url: string;
  } | null>(null);
  const active = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const clear = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
  };
  useEffect(
    () => () => {
      active.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    []
  );
  const run = async (mode: "expand" | "resize") => {
    if (active.current || disabled || (mode === "expand" && !canExpand)) return;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError("");
    setNotice("");
    clear();
    try {
      const response = await fetch(src, {
        cache: "no-store",
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)])
      });
      if (!response.ok) throw Error("IMAGE_UNAVAILABLE");
      const blob = await response.blob();
      abort.signal.throwIfAborted();
      if (mode === "expand") {
        const draft = await expandImageDraft(blob, mime, ratio);
        abort.signal.throwIfAborted();
        const url = URL.createObjectURL(draft.blob);
        previewUrl.current = url;
        setPreview({ draft, ratio, url });
      } else {
        const result = await resizeImageLocally(blob, mime, factor);
        abort.signal.throwIfAborted();
        const url = URL.createObjectURL(result.blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `image-resampled-${result.width}x${result.height}.png`;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        setNotice(
          `Локально масштабировано: ${result.width} × ${result.height}. Новые детали моделью не созданы.`
        );
      }
    } catch (cause) {
      if (!abort.signal.aborted) setError(String(cause));
    } finally {
      if (active.current === abort) {
        active.current = null;
        if (!abort.signal.aborted) setBusy(false);
      }
    }
  };
  return (
    <details className={styles.references}>
      <summary>Расширение холста и масштаб</summary>
      <p>
        AI-upscale пока не подтверждён провайдером. Локальное масштабирование использует обычную
        интерполяцию, не добавляет новых деталей и не расходует лимит ИИ.
      </p>
      <label>
        Масштаб
        <select
          value={factor}
          disabled={disabled || busy}
          onChange={(e) => setFactor(Number(e.target.value))}
        >
          <option value={2}>2×</option>
          <option value={4}>4×</option>
        </select>
      </label>
      <button type="button" disabled={disabled || busy} onClick={() => void run("resize")}>
        Скачать увеличенную копию
      </button>
      <p>
        Расширение холста готовит новый PNG и маску вокруг исходника. Заполнение краёв выполняется
        существующей моделью редактирования только после отдельного запуска.
      </p>
      <label>
        Формат холста
        <select
          value={ratio}
          disabled={disabled || busy}
          onChange={(e) => {
            setRatio(e.target.value as ImageRatio);
            clear();
          }}
        >
          <option value="1:1">1:1</option>
          <option value="3:2">3:2</option>
          <option value="2:3">2:3</option>
        </select>
      </label>
      <button
        type="button"
        disabled={disabled || busy || !canExpand}
        onClick={() => void run("expand")}
      >
        Подготовить расширение
      </button>
      {preview && (
        <>
          <img
            alt="Подготовленный холст с незаполненными краями"
            src={preview.url}
            style={{ width: "100%" }}
          />
          <p>
            Исходник вписан без растягивания; светлые края станут редактируемой зоной. Исходные
            пиксели могут быть масштабированы.
          </p>
          <button
            type="button"
            disabled={disabled || busy || !canExpand}
            onClick={() => {
              onExpand(preview.draft, preview.ratio);
              clear();
            }}
          >
            Применить холст и маску к черновику
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
