"use client";

import { useRef } from "react";
import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";
import styles from "./composer-handoff.module.css";

export type ComposerSources = { text: string; files: ChatAttachment[] };

const copyHints = {
  forma: "Скопировать исходник Forma-Pipe в редактор. Сборка запускается отдельно.",
  canvas: "Открыть копию в новом черновике выбранного проекта",
  agent: "Добавить в черновик агента без отправки",
  tables: "Открыть копию таблицы локально",
  files: "Разобрать копию на устройстве",
  images: "Добавить к описанию или референсам без запуска генерации",
  video: "Добавить к описанию сцены без запуска генерации"
};

export function composerFile(item: ChatAttachment): File {
  if ("content" in item) {
    // The composer stores extracted text for Office documents, not the original binary.
    const name = /\.(md|txt|csv|tsv)$/i.test(item.name) ? item.name : item.name + ".txt";
    return new File([item.content], name, { type: "text/plain" });
  }
  const bytes = Uint8Array.from(atob(item.data_base64), (c) => c.charCodeAt(0));
  return new File([bytes], item.name, { type: item.media_type });
}

export function ComposerSourcePicker({
  sources,
  disabled,
  target,
  onPick
}: {
  sources: ComposerSources;
  disabled: boolean;
  target: keyof typeof copyHints;
  onPick: (source: ChatAttachment) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const items: ChatAttachment[] = [
    ...(sources.text.trim() && (target !== "tables" || /[,;\t].*\r?\n/.test(sources.text))
      ? [{ name: "Текст сообщения", content: sources.text }]
      : []),
    ...sources.files.filter((file) => {
      if (target === "forma")
        return "content" in file && !file.source_type && /\.forma$/i.test(file.name);
      if (target === "tables") return "content" in file && /\.(csv|tsv)$/i.test(file.name);
      return "content" in file || target === "agent" || target === "files" || target === "images";
    })
  ];
  if (!items.length) return null;
  return (
    <details className={styles.picker} ref={panel}>
      <summary>Взять из чата</summary>
      <p>{copyHints[target]}</p>
      <div>
        {items.map((item, index) => (
          <button
            type="button"
            disabled={disabled}
            key={index}
            onClick={() => {
              if (panel.current) panel.current.open = false;
              onPick(item);
            }}
          >
            {item.name}
            {"source_type" in item && item.source_type ? " · извлечённый текст" : ""}
          </button>
        ))}
      </div>
    </details>
  );
}

export function BackToComposer({ onReturn }: { onReturn: () => void }) {
  return (
    <button className={styles.back} type="button" onClick={onReturn}>
      <span aria-hidden="true">←</span> Вернуться в чат
    </button>
  );
}
