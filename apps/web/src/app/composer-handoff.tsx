"use client";

import { useRef } from "react";
import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";
import styles from "./composer-handoff.module.css";

export type ComposerSources = { text: string; files: ChatAttachment[] };

export function ComposerSourcePicker({
  sources,
  disabled,
  target,
  onPick
}: {
  sources: ComposerSources;
  disabled: boolean;
  target: "canvas" | "agent";
  onPick: (source: ChatAttachment) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const items: ChatAttachment[] = [
    ...(sources.text.trim() ? [{ name: "Текст сообщения", content: sources.text }] : []),
    ...sources.files.filter((file) => target === "agent" || "content" in file)
  ];
  if (!items.length) return null;
  return (
    <details className={styles.picker} ref={panel}>
      <summary>Взять из чата</summary>
      <p>
        {target === "canvas"
          ? "Открыть копию в новом черновике выбранного проекта"
          : "Добавить в черновик агента без отправки"}
      </p>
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
