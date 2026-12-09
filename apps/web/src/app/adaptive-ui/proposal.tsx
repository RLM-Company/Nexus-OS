"use client";
import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { applyAdaptivePatch } from "@cosmora/contracts";
import { useAdaptiveUI, withProfile } from "./provider";
import { MiniAppView } from "./mini-app-view";
export const AdaptiveProposalContext = createContext(false);
export function AdaptiveProposal({ raw }: { raw: string }) {
  const ready = useContext(AdaptiveProposalContext);
  const { settings, profile, save } = useAdaptiveUI();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [applied, setApplied] = useState(false);
  let candidate = null;
  try {
    if (raw.length <= 24000) candidate = applyAdaptivePatch(profile, JSON.parse(raw) as unknown);
  } catch {
    /* invalid data */
  }
  if (!ready) return <p>Предложение оформления будет доступно после завершения ответа.</p>;
  if (!candidate)
    return <p>Не удалось проверить предложение оформления. Текущий интерфейс не изменён.</p>;
  const next = candidate;
  const changes = (
    ["theme", "accent", "font", "density", "radius", "sidebar", "reducedMotion"] as const
  ).filter((key) => profile[key] !== next[key]);
  const labels = {
    theme: "Тема",
    accent: "Акцент",
    font: "Шрифт",
    density: "Плотность",
    radius: "Скругление",
    sidebar: "Боковая панель",
    reducedMotion: "Уменьшение движения"
  };
  const submit = async () => {
    if (!settings || applied || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await save(withProfile(settings, next));
      setApplied(true);
      setNotice("Оформление сохранено.");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Изменения не сохранены.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="adaptive-proposal" aria-label="Предложение изменить интерфейс">
      <strong>Изменения профиля «{profile.name}»</strong>
      <ul>
        {changes.map((k) => (
          <li key={k}>
            {labels[k]}: {String(profile[k])} → {String(next[k])}
          </li>
        ))}
        {next.widgets
          .filter((w) => !profile.widgets.some((p) => JSON.stringify(p) === JSON.stringify(w)))
          .map((w) => (
            <li key={w.id}>Добавить или обновить: {w.title}</li>
          ))}
        {profile.widgets
          .filter((w) => !next.widgets.some((p) => p.id === w.id))
          .map((w) => (
            <li key={"remove-" + w.id}>Удалить: {w.title}</li>
          ))}
      </ul>
      <div className="adaptive-preview" data-preview-theme={next.theme}>
        <strong>
          {next.theme === "dark" ? "Тёмная тема" : next.theme === "warm" ? "Тёплая тема" : "Orbit"}
        </strong>
        <div className="adaptive-controls">
          {next.widgets.map((w) => (
            <span key={w.id}>{w.title}</span>
          ))}
        </div>
      </div>
      {next.widgets
        .filter(
          (w) =>
            w.kind === "app" &&
            !profile.widgets.some((p) => JSON.stringify(p) === JSON.stringify(w))
        )
        .map((w) => (
          <div key={w.id}>
            <strong>Предпросмотр: {w.title}</strong>
            <MiniAppView widget={w} />
          </div>
        ))}
      <p>
        Изменится только ваше оформление. Разрешения, данные чатов и системные функции останутся
        прежними.
      </p>
      <button
        type="button"
        disabled={!settings || busy || applied || JSON.stringify(next) === JSON.stringify(profile)}
        onClick={() => void submit()}
      >
        {applied ? "Применено" : "Применить оформление"}
      </button>
      {notice && <small role="status">{notice}</small>}
      <Link href="/desktop">Рабочий стол</Link> ·{" "}
      <Link href="/personal-settings#adaptive-ui">Настройки и откат</Link>
    </section>
  );
}
