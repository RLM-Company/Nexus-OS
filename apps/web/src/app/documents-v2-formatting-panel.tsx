"use client";
import { useState, type CSSProperties } from "react";
import type { DocumentInlineStyle, DocumentsV2 } from "@cosmora/contracts";
import {
  formatTextRange,
  replaceStyledText,
  type StyledTextBlock
} from "@cosmora/core/documents-browser";
import styles from "./documents-v2-editor.module.css";

const fontChoices = ["Arial", "Times New Roman", "Georgia", "Verdana", "Calibri", "Courier New"];
type TextProps = {
  block: StyledTextBlock;
  disabled: boolean;
  locked: boolean;
  listNumber: number;
  label: string;
  onChange: (block: StyledTextBlock) => void;
  onError: (message: string) => void;
  onSelection?:
    ((range: { block_id: string; start_utf16: number; end_utf16: number }) => void) | undefined;
};
function inlineCss(style: DocumentInlineStyle): CSSProperties {
  return {
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? "italic" : undefined,
    textDecoration: style.underline ? "underline" : undefined,
    color: style.color,
    fontFamily: style.font_family,
    fontSize: style.font_pt === undefined ? undefined : style.font_pt + "pt"
  };
}
export function StyledTextPreview({
  block,
  listNumber
}: {
  block: StyledTextBlock;
  listNumber: number;
}) {
  const segments: { start: number; end: number; style: DocumentInlineStyle }[] = [];
  let at = 0;
  for (const span of block.spans ?? []) {
    if (at < span.start_utf16) segments.push({ start: at, end: span.start_utf16, style: {} });
    segments.push({ start: span.start_utf16, end: span.end_utf16, style: span.style });
    at = span.end_utf16;
  }
  if (at < block.text.length) segments.push({ start: at, end: block.text.length, style: {} });
  return (
    <div className={styles.styledPreview} aria-label="Предпросмотр форматирования">
      {block.kind === "paragraph" && block.list_kind && (
        <span aria-hidden="true">{block.list_kind === "bullet" ? "• " : listNumber + ". "}</span>
      )}
      {segments.map((segment) => (
        <span key={segment.start} style={inlineCss(segment.style)}>
          {block.text.slice(segment.start, segment.end)}
        </span>
      ))}
    </div>
  );
}
export function StyledTextEditor({
  block,
  disabled,
  locked,
  listNumber,
  label,
  onChange,
  onError,
  onSelection
}: TextProps) {
  const [range, setRange] = useState<{ start: number; end: number; text: string } | null>(null);
  const selected = range && range.text === block.text && range.start < range.end ? range : null;
  const [color, setColor] = useState("#222222");
  const [font, setFont] = useState("Arial");
  const [size, setSize] = useState("12");
  const apply = (patch: DocumentInlineStyle | null) => {
    if (!selected || disabled || locked) return;
    try {
      onChange(formatTextRange(block, selected.start, selected.end, patch));
    } catch {
      onError("Невозможно применить форматирование к выделенному диапазону.");
    }
  };
  return (
    <div className={styles.textEditor}>
      <textarea
        aria-label={label}
        rows={
          block.kind === "heading"
            ? 2
            : Math.min(12, Math.max(3, Math.ceil(block.text.length / 80)))
        }
        value={block.text}
        maxLength={100000}
        disabled={disabled}
        onSelect={(event) => {
          const start = event.currentTarget.selectionStart,
            end = event.currentTarget.selectionEnd;
          setRange({ start, end, text: block.text });
          if (start < end)
            onSelection?.({ block_id: block.id, start_utf16: start, end_utf16: end });
        }}
        onChange={(event) => {
          try {
            onChange(replaceStyledText(block, event.target.value));
            setRange(null);
          } catch {
            onError("Изменение нарушает допустимые диапазоны форматирования.");
          }
        }}
      />
      {!locked && (
        <fieldset className={styles.formatTools} disabled={disabled || !selected}>
          <legend>
            {selected
              ? "Выделено символов: " + (selected.end - selected.start)
              : "Выделите фрагмент текста"}
          </legend>
          <button type="button" aria-label="Жирный" onClick={() => apply({ bold: true })}>
            <b>Ж</b>
          </button>
          <button type="button" aria-label="Курсив" onClick={() => apply({ italic: true })}>
            <i>К</i>
          </button>
          <button
            type="button"
            aria-label="Подчёркивание"
            onClick={() => apply({ underline: true })}
          >
            <u>Ч</u>
          </button>
          <label>
            Цвет
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </label>
          <button type="button" onClick={() => apply({ color })}>
            Применить цвет
          </button>
          <label>
            Шрифт
            <select value={font} onChange={(e) => setFont(e.target.value)}>
              {fontChoices.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => apply({ font_family: font })}>
            Применить шрифт
          </button>
          <label>
            Размер, пт
            <input
              type="number"
              min={4}
              max={144}
              value={size}
              onChange={(e) => setSize(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!Number.isFinite(Number(size)) || Number(size) < 4 || Number(size) > 144}
            onClick={() => apply({ font_pt: Number(size) })}
          >
            Применить размер
          </button>
          <button type="button" onClick={() => apply(null)}>
            Очистить оформление
          </button>
        </fieldset>
      )}
      {Boolean(block.spans?.length || (block.kind === "paragraph" && block.list_kind)) && (
        <StyledTextPreview block={block} listNumber={listNumber} />
      )}
    </div>
  );
}
const pageFields = [
  ["width_mm", "Ширина", 50],
  ["height_mm", "Высота", 50],
  ["margin_top_mm", "Верхнее поле", 0],
  ["margin_bottom_mm", "Нижнее поле", 0],
  ["margin_left_mm", "Левое поле", 0],
  ["margin_right_mm", "Правое поле", 0]
] as const;
export function DocumentPageFormatting({
  document,
  disabled,
  onChange
}: {
  document: DocumentsV2;
  disabled: boolean;
  onChange: (document: DocumentsV2) => void;
}) {
  const style = document.default_style;
  return (
    <fieldset className={styles.pageSettings} disabled={disabled || document.formatting_locked}>
      <legend>Оформление документа{document.formatting_locked ? " · закреплено" : ""}</legend>
      <label>
        Шрифт
        <input
          value={style.font_family}
          maxLength={128}
          onChange={(e) =>
            onChange({ ...document, default_style: { ...style, font_family: e.target.value } })
          }
        />
      </label>
      {(["font_pt", "line_spacing", "first_line_mm"] as const).map((key) => (
        <label key={key}>
          {key === "font_pt"
            ? "Размер, пт"
            : key === "line_spacing"
              ? "Интервал"
              : "Абзацный отступ, мм"}
          <input
            type="number"
            min={key === "font_pt" ? 4 : key === "line_spacing" ? 0.5 : 0}
            max={key === "font_pt" ? 144 : key === "line_spacing" ? 4 : 500}
            step={key === "line_spacing" ? 0.05 : 0.5}
            value={style[key]}
            onChange={(e) =>
              onChange({ ...document, default_style: { ...style, [key]: Number(e.target.value) } })
            }
          />
        </label>
      ))}
      <label>
        Выравнивание
        <select
          value={style.alignment}
          onChange={(e) =>
            onChange({
              ...document,
              default_style: {
                ...style,
                alignment: e.target.value as DocumentsV2["default_style"]["alignment"]
              }
            })
          }
        >
          <option value="left">Слева</option>
          <option value="center">По центру</option>
          <option value="right">Справа</option>
          <option value="justify">По ширине</option>
        </select>
      </label>
      {pageFields.map(([key, label, min]) => (
        <label key={key}>
          {label}, мм
          <input
            type="number"
            min={min}
            max={500}
            step={0.5}
            value={document.page_layout[key]}
            onChange={(e) =>
              onChange({
                ...document,
                page_layout: { ...document.page_layout, [key]: Number(e.target.value) }
              })
            }
          />
        </label>
      ))}
    </fieldset>
  );
}
