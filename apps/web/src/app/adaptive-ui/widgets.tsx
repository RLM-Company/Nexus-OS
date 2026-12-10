"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import type { AdaptiveWidget } from "@cosmora/contracts";
import { Pong } from "./pong";
import { ServiceWidget } from "./service-widget";
import { MiniAppView } from "./mini-app-view";
export function evaluateWidget(
  fields: NonNullable<AdaptiveWidget["fields"]>,
  operation: AdaptiveWidget["operation"]
): number | null {
  const nums = fields.map((f) => f.value);
  const result =
    operation === "sum"
      ? nums.reduce((a, b) => a + b, 0)
      : operation === "product"
        ? nums.reduce((a, b) => a * b, 1)
        : operation === "difference"
          ? nums[0]! - nums[1]!
          : operation === "ratio" && nums[1] !== 0
            ? nums[0]! / nums[1]!
            : NaN;
  return Number.isFinite(result) ? result : null;
}
function useTime() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
function Clock({ zone }: { zone?: string | undefined }) {
  const now = useTime();
  return (
    <>
      <output>
        {now?.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: zone }) ??
          "—"}
      </output>
      <small>
        {now?.toLocaleDateString("ru-RU", {
          weekday: "long",
          day: "numeric",
          month: "long",
          timeZone: zone
        }) ?? ""}{" "}
        {zone ?? "Местное время"}
      </small>
    </>
  );
}
function Calendar() {
  const now = useTime();
  const [offset, setOffset] = useState(0);
  if (!now) return <p>Загрузка календаря…</p>;
  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const blanks = (month.getDay() + 6) % 7;
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return (
    <>
      <div className="adaptive-controls">
        <button
          type="button"
          aria-label="Предыдущий месяц"
          onClick={() => setOffset((n) => Math.max(-120, n - 1))}
        >
          ‹
        </button>
        <strong>{month.toLocaleDateString("ru-RU", { month: "long", year: "numeric" })}</strong>
        <button
          type="button"
          aria-label="Следующий месяц"
          onClick={() => setOffset((n) => Math.min(120, n + 1))}
        >
          ›
        </button>
      </div>
      <div className="adaptive-calendar">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((d) => (
          <span key={d}>{d}</span>
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <span key={"blank" + i} />
        ))}
        {Array.from({ length: count }, (_, i) => (
          <span key={i} aria-current={offset === 0 && i + 1 === now.getDate() ? "date" : undefined}>
            {i + 1}
          </span>
        ))}
      </div>
    </>
  );
}
function LocalWidget({
  widget,
  onSave
}: {
  widget: AdaptiveWidget;
  onSave?: (widget: AdaptiveWidget) => Promise<void>;
}) {
  const [text, setText] = useState(widget.text ?? "");
  const [value, setValue] = useState(widget.value ?? 0);
  const [fields, setFields] = useState(widget.fields ?? []);
  const [items, setItems] = useState(widget.items ?? []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const save = async () => {
    if (!onSave) return;
    setBusy(true);
    setNotice("");
    try {
      await onSave({
        ...widget,
        ...(widget.kind === "notes" ? { text } : {}),
        ...(widget.kind === "counter" ? { value } : {}),
        ...(widget.fields ? { fields } : {}),
        ...(widget.items ? { items } : {})
      });
      setNotice("Сохранено");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Ошибка сохранения");
    } finally {
      setBusy(false);
    }
  };
  const result = evaluateWidget(fields, widget.operation);
  return (
    <>
      {widget.kind === "notes" ? (
        <textarea
          aria-label={widget.title}
          value={text}
          maxLength={4000}
          onChange={(event) => setText(event.target.value)}
        />
      ) : null}
      {widget.kind === "counter" ? (
        <>
          <output>{value}</output>
          <div className="adaptive-controls">
            <button type="button" onClick={() => setValue((v) => Math.max(-1000000, v - 1))}>
              −1
            </button>
            <button type="button" onClick={() => setValue((v) => Math.min(1000000, v + 1))}>
              +1
            </button>
            <button type="button" onClick={() => setValue(0)}>
              Сброс
            </button>
          </div>
        </>
      ) : null}
      {widget.kind === "custom" && widget.text && <p>{widget.text}</p>}
      {fields.map((field, i) => (
        <label key={i}>
          {field.label}
          <input
            type="number"
            min={widget.display === "bar" ? 0 : -1000000}
            max={1000000}
            value={field.value}
            onChange={(event) => {
              const n = event.target.valueAsNumber;
              if (Number.isFinite(n))
                setFields((prev) =>
                  prev.map((f, j) =>
                    j === i
                      ? {
                          ...f,
                          value: Math.max(
                            widget.display === "bar" ? 0 : -1000000,
                            Math.min(1000000, n)
                          )
                        }
                      : f
                  )
                );
            }}
          />
        </label>
      ))}
      {items.map((item, i) => (
        <label key={i}>
          <input
            type="checkbox"
            checked={item.done}
            onChange={(event) =>
              setItems((prev) =>
                prev.map((x, j) => (i === j ? { ...x, done: event.target.checked } : x))
              )
            }
          />
          {item.label}
        </label>
      ))}
      {widget.display === "bar" && (
        <div className="adaptive-bar">
          {fields.map((field, i) => (
            <label key={i}>
              {field.label} · {field.value}
              <progress
                value={Math.max(0, field.value)}
                max={Math.max(1, ...fields.map((f) => f.value))}
              />
            </label>
          ))}
        </div>
      )}
      {widget.operation && (
        <output>
          {result === null
            ? "Нет результата"
            : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 6 }).format(result)}
        </output>
      )}
      {onSave &&
        (widget.kind === "notes" ||
          widget.kind === "counter" ||
          fields.length > 0 ||
          items.length > 0) && (
          <button type="button" disabled={busy} onClick={() => void save()}>
            Сохранить
          </button>
        )}
      {notice && <small role="status">{notice}</small>}
    </>
  );
}
export function WidgetBody({
  widget,
  onSave
}: {
  widget: AdaptiveWidget;
  onSave?: (widget: AdaptiveWidget) => Promise<void>;
}) {
  switch (widget.kind) {
    case "clock":
      return <Clock zone={widget.zone} />;
    case "calendar":
      return <Calendar />;
    case "pong":
      return <Pong />;
    case "app":
      return <MiniAppView widget={widget} {...(onSave ? { onSave } : {})} />;
    case "tasks":
    case "github":
    case "usage":
      return <ServiceWidget kind={widget.kind} />;
    default:
      return (
        <LocalWidget key={JSON.stringify(widget)} widget={widget} {...(onSave ? { onSave } : {})} />
      );
  }
}
export function DesktopLink() {
  return (
    <Link className="adaptive-desktop-link" href="/desktop">
      Рабочий стол
    </Link>
  );
}
