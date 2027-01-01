"use client";
import { useEffect, useRef, useState } from "react";

import { WorkspaceIcon } from "../workspace-icons";
import { useOrbitDetails } from "./orbit-motion";
import { EffortSlider } from "./effort-slider";
import slider from "./effort-slider.module.css";
import styles from "./kosmora-controls.module.css";

export type ExecutionPreferences = {
  version: number;
  model_profile: "mercurius" | "mars" | "jupiter" | "saturnus" | "mirage";
  autonomy: number;
  turbo: boolean;
};
type Profile = {
  id: ExecutionPreferences["model_profile"];
  name: string;
  description: string;
  available?: boolean;
  reason?: string | null;
  usage?: {
    month: string;
    admissions: number;
    reserved_tokens: number;
    verified_tokens: number;
    verified: number;
  };
};
type SettingsData = {
  execution?: ExecutionPreferences;
  profiles?: Profile[];
  reasoning?: {
    effort: "low" | "medium" | "high" | null;
    supported_efforts: ("low" | "medium" | "high")[];
  };
};
const levels = ["low", "medium", "high"] as const;
const names = ["Низкое", "Среднее", "Высокое"];
const order = ["saturnus", "jupiter", "mars", "mercurius", "mirage"];
export function ModelPicker({
  disabled = false,
  advanced = false
}: {
  disabled?: boolean;
  advanced?: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const title = useRef<HTMLButtonElement>(null);

  const [data, setData] = useState<SettingsData | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [autonomyPreview, setAutonomyPreview] = useState(2);
  const locked = useRef(false),
    menu = useRef<HTMLDetailsElement>(null);
  useOrbitDetails(menu);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = panel.current,
      details = menu.current;
    if (!box || !details) return;
    const place = () => {
      if (!details.open) {
        expand(false);
        if (box.matches(":popover-open")) box.hidePopover();
        return;
      }
      if (box.showPopover && !box.matches(":popover-open")) box.showPopover();
      const r = details.getBoundingClientRect();
      const h = box.offsetHeight,
        w = box.offsetWidth;
      const below = r.bottom + 10,
        above = r.top - h - 10;
      const top =
        above >= 12
          ? above
          : below + h <= window.innerHeight - 12
            ? below
            : Math.max(12, (window.innerHeight - h) / 2);
      box.style.top = top + "px";
      const workspace = details.closest(".workspace");
      const bounds = workspace?.getBoundingClientRect();
      // Keep the welcome illustration clear when there is room to open towards the rail.
      const railSide = !!bounds && !!workspace?.querySelector(".hero") && bounds.width >= 990;
      const left =
        innerWidth < 560
          ? (innerWidth - w) / 2
          : railSide
            ? Math.max(bounds.left + 16, r.right - w + 6)
            : r.left - 12;
      box.style.left = Math.max(12, Math.min(innerWidth - w - 12, left)) + "px";
      box.style.transformOrigin =
        (railSide ? "right" : "left") + (above >= 12 ? " bottom" : " top");
    };
    const observer = new ResizeObserver(place);
    observer.observe(box);
    observer.observe(details);
    details.addEventListener("toggle", place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      details.removeEventListener("toggle", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, []);
  const life = useRef<AbortController | null>(null);
  async function load(signal?: AbortSignal): Promise<SettingsData> {
    const response = await fetch("/api/v1/personal-settings", {
      cache: "no-store",
      ...(signal ? { signal } : {})
    });
    if (!response.ok) throw Error("Настройки недоступны.");
    return response.json() as Promise<SettingsData>;
  }
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    const refresh = () => {
      if (!locked.current)
        void load(controller.signal)
          .then((value) => {
            if (!controller.signal.aborted) setData(value);
          })
          .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    if (!busy) {
      setAutonomyPreview(data?.execution?.autonomy ?? 2);
    }
  }, [data?.execution?.autonomy, busy]);
  async function update(change: Partial<Omit<ExecutionPreferences, "version">>) {
    if (locked.current || disabled || !data?.execution) return;
    locked.current = true;
    setBusy(true);
    setError("");
    const signal = life.current?.signal;
    try {
      const latest = await load(signal);
      if (!latest.execution) throw Error();
      const response = await fetch("/api/v1/personal-settings/execution", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        ...(signal ? { signal } : {}),
        body: JSON.stringify({
          expected_version: latest.execution.version,
          model_profile: latest.execution.model_profile,
          autonomy: latest.execution.autonomy,
          turbo: latest.execution.turbo,
          ...change
        })
      });
      if (response.status === 403 && change.model_profile === "mirage") {
        if (!signal?.aborted) {
          setData(latest);
          setError("Mirage недоступен. Проверьте подключение модели и тариф.");
        }
        return;
      }
      if (!response.ok) throw Error();
      const result = (await response.json()) as { execution: ExecutionPreferences };
      if (!signal?.aborted) {
        setData(
          (current) =>
            ({
              ...latest,
              reasoning: current?.reasoning ?? latest.reasoning,
              execution: result.execution
            }) as SettingsData
        );
        window.dispatchEvent(
          new CustomEvent("kosmora:execution-settings", { detail: result.execution })
        );
      }
    } catch {
      if (!signal?.aborted) setError("Не удалось сохранить. Повторите выбор.");
    } finally {
      locked.current = false;
      if (!signal?.aborted) setBusy(false);
    }
  }
  async function effort(value: "low" | "medium" | "high" | null) {
    if (disabled || saving) return;

    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/v1/personal-settings/reasoning", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ effort: value }),
        signal: life.current!.signal
      });
      if (!response.ok) throw Error();
      const reasoning = (await response.json()) as NonNullable<SettingsData["reasoning"]>;
      if (!life.current?.signal.aborted) setData((current) => ({ ...current, reasoning }));
    } catch {
      if (!life.current?.signal.aborted) setError("Усилия не изменены. Повторите выбор.");
    } finally {
      if (!life.current?.signal.aborted) {
        setSaving(false);
        setPreview(null);
      }
    }
  }
  const unavailable = disabled || busy || !data?.execution;
  const active = data?.profiles?.find((profile) => profile.id === data.execution?.model_profile);

  const mirage = data?.profiles?.find((p) => p.id === "mirage");
  const current = data?.reasoning?.effort;
  const index = preview ?? levels.indexOf(current ?? "medium");
  const available =
    active?.id !== "mirage" &&
    levels.every((level) => data?.reasoning?.supported_efforts.includes(level));
  const name = !available ? "Недоступно" : preview === null && !current ? "Авто" : names[index]!;
  const fast = !!data?.execution?.turbo;
  const models = [...(data?.profiles ?? [])].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id)
  );
  return (
    <span className="model-controls">
      <details className={styles.modelPicker} ref={menu} data-model-picker>
        <summary
          aria-label="Выбор модели"
          aria-disabled={disabled}
          onClick={(e) => {
            if (disabled) e.preventDefault();
          }}
        >
          <span>
            {active?.name ?? "Модель"}
            {active?.available === false ? " · Недоступно" : ""}
          </span>
        </summary>
        <div
          ref={panel}
          popover="manual"
          className={slider.panel}
          role="group"
          aria-label="Параметры модели"
        >
          <div className={slider.top}>
            <button
              type="button"
              aria-label="Ускорение"
              title="Ускорение"
              aria-pressed={fast}
              disabled={unavailable}
              onClick={() => void update({ turbo: !fast })}
            >
              <WorkspaceIcon name="bolt" />
            </button>
            <button
              type="button"
              className={slider.title}
              ref={title}
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              <strong>{name}</strong>
              <span>
                {active?.name ?? "Выбор модели"}
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor">
                  <path d="m6 3 5 5-5 5" />
                </svg>
              </span>
            </button>
            <button
              type="button"
              title="Вернуть автоматический выбор усилия"
              aria-label="Сбросить усилие"
              disabled={saving || disabled || !available}
              onClick={() => void effort(null)}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 5v6h6M3.3 11a9 9 0 1 1 1.8 6" />
              </svg>
            </button>
          </div>
          {expanded && (
            <div className={slider.list}>
              {!models.length && <p>Список моделей недоступен</p>}
              {models.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  disabled={unavailable || m.available === false}
                  aria-pressed={m.id === active?.id}
                  title={m.reason ?? m.description}
                  onClick={() => {
                    expand(false);
                    title.current?.focus();
                    if (m.id !== active?.id) void update({ model_profile: m.id });
                  }}
                >
                  {m.name}
                  {m.available === false && <small>Недоступно</small>}
                  {m.id === active?.id && <WorkspaceIcon name="check" />}
                </button>
              ))}
              {mirage && (
                <div className={slider.mirage} aria-label="Возможности Mirage">
                  <p>{mirage.description}</p>
                  {mirage.reason && <p>{mirage.reason}</p>}
                  {mirage.usage && mirage.usage.admissions > 0 && (
                    <p>
                      За {mirage.usage.month} (UTC) зарезервировано{" "}
                      {mirage.usage.reserved_tokens.toLocaleString("ru-RU")} токенов. Подтверждённый
                      расход — {mirage.usage.verified_tokens.toLocaleString("ru-RU")} токенов по{" "}
                      {mirage.usage.verified} из {mirage.usage.admissions} запросов.
                    </p>
                  )}
                </div>
              )}
              <a href="/personal-settings#model-settings">Настройки модели</a>
            </div>
          )}
          <EffortSlider
            index={index}
            automatic={!current}
            max={2}
            label="Уровень усилий"
            text={name}
            disabled={!available || saving || disabled}
            boost={fast && available}
            change={setPreview}
            cancel={() => setPreview(null)}
            commit={(n) => void effort(levels[n]!)}
          />
          {advanced && (
            <>
              <div className={slider.caption}>
                Автономность <output>{autonomyPreview}/6</output>
              </div>
              <EffortSlider
                index={autonomyPreview}
                max={6}
                label="Уровень автономности"
                text={autonomyPreview + " из 6"}
                disabled={unavailable}
                change={setAutonomyPreview}
                cancel={() => setAutonomyPreview(data?.execution?.autonomy ?? 2)}
                commit={(n) => void update({ autonomy: n })}
              />
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </details>
    </span>
  );
}
