"use client";
import { useState } from "react";
import type { DocumentsV2Block } from "@cosmora/contracts";
import { documentRequest, jsonRequest } from "./documents-v2-template-client";
import { documentUrl } from "./documents-v2-generation-client";
import styles from "./documents-v2-editor.module.css";

type ImageBlock = Extract<DocumentsV2Block, { kind: "image" }>;
type Asset = {
  id: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
};
type Run = (action: (signal: AbortSignal) => Promise<void>) => Promise<void>;
export function DocumentImageInsert({
  projectId,
  documentId,
  disabled,
  run,
  onInsert
}: {
  projectId: string;
  documentId: string;
  disabled: boolean;
  run: Run;
  onInsert: (block: ImageBlock) => void;
}) {
  const [mediaId, setMediaId] = useState("");
  const url = documentUrl(projectId, documentId) + "/images";
  const insert = (asset: Asset) =>
    onInsert({ id: crypto.randomUUID(), kind: "image", asset_id: asset.id, alt: "" });
  return (
    <fieldset className={styles.toolbar} disabled={disabled}>
      <legend>Вставка изображения</legend>
      <label>
        Файл PNG, JPEG или WebP до 8 МБ
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            void run(async (signal) => {
              if (file.size < 1 || file.size > 8000000)
                throw Error("Допустимый размер изображения — до 8 МБ.");
              const asset = await documentRequest<Asset>(url, {
                method: "POST",
                headers: { "content-type": "application/vnd.kosmora.document-image" },
                body: file,
                signal
              });
              signal.throwIfAborted();
              insert(asset);
            });
          }}
        />
      </label>
      <label>
        ID изображения из Image Studio
        <input
          value={mediaId}
          maxLength={36}
          onChange={(event) => setMediaId(event.target.value)}
          placeholder="ID готового ресурса"
        />
      </label>
      <button
        type="button"
        disabled={!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(mediaId)}
        onClick={() =>
          void run(async (signal) => {
            const asset = await documentRequest<Asset>(
              url + "/from-media",
              jsonRequest("POST", { media_id: mediaId }, signal)
            );
            signal.throwIfAborted();
            insert(asset);
            setMediaId("");
          })
        }
      >
        Вставить из Image Studio
      </button>
      <small>Копия хранится в документе независимо от исходного медиаресурса.</small>
    </fieldset>
  );
}

export function DocumentImageEditor({
  projectId,
  documentId,
  block,
  disabled,
  locked,
  onChange
}: {
  projectId: string;
  documentId: string;
  block: ImageBlock;
  disabled: boolean;
  locked: boolean;
  onChange: (block: ImageBlock) => void;
}) {
  const src = documentUrl(projectId, documentId) + "/images/" + encodeURIComponent(block.asset_id);
  return (
    <div className={styles.imageEditor}>
      <figure
        className={styles.imageFigure}
        style={{
          width: (block.width_percent ?? 100) + "%",
          marginLeft: block.placement === "left" ? 0 : "auto",
          marginRight: block.placement === "right" ? 0 : "auto"
        }}
      >
        {/* Authenticated same-origin asset, not a remote optimizer request. */}
        <img
          src={src}
          alt={block.alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
        {block.caption && <figcaption>{block.caption}</figcaption>}
      </figure>
      <label>
        Описание изображения
        <input
          maxLength={100000}
          disabled={disabled}
          value={block.alt}
          onChange={(event) => onChange({ ...block, alt: event.target.value })}
        />
      </label>
      <label>
        Подпись
        <input
          maxLength={1000}
          disabled={disabled}
          value={block.caption ?? ""}
          onChange={(event) => onChange({ ...block, caption: event.target.value })}
        />
      </label>
      <fieldset className={styles.toolbar} disabled={disabled || locked}>
        <legend>Размер и размещение</legend>
        <label>
          Ширина, %
          <input
            type="range"
            min={10}
            max={100}
            value={block.width_percent ?? 100}
            onChange={(event) => onChange({ ...block, width_percent: Number(event.target.value) })}
          />
          {block.width_percent ?? 100}%
        </label>
        <label>
          Положение
          <select
            value={block.placement ?? "center"}
            onChange={(event) =>
              onChange({
                ...block,
                placement: event.target.value as NonNullable<ImageBlock["placement"]>
              })
            }
          >
            <option value="left">Слева</option>
            <option value="center">По центру</option>
            <option value="right">Справа</option>
          </select>
        </label>
        <label>
          Обтекание при вёрстке
          <select
            value={block.wrap ?? "block"}
            onChange={(event) =>
              onChange({ ...block, wrap: event.target.value as NonNullable<ImageBlock["wrap"]> })
            }
          >
            <option value="block">Отдельный блок</option>
            <option value="around">Вокруг изображения</option>
          </select>
        </label>
      </fieldset>
      {block.wrap === "around" && (
        <small>
          Обтекание зависит от ширины, расположения и соседнего абзаца. Проверьте печатный
          предпросмотр.
        </small>
      )}
    </div>
  );
}
