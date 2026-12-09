"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";
import { exportImageDeck } from "./image-export";
import type { Deck } from "./model";
import { observePresentationRun } from "./observe-model-run";
import styles from "./presentations.module.css";

type PlannedSlide = {
  slide_id: string;
  title: string;
  body: string;
  notes: string;
  direction: string;
};
type Versions = { version: number; deck_version: number };
type Plan = Versions & {
  content_key: string;
  plan: PlannedSlide[] | null;
  suggestion: PlannedSlide[] | null;
  issue: string | null;
  ai_available: boolean;
  preserve_exact: boolean;
};
type Candidate = {
  job_id: string;
  attempt: string;
  status: string;
  error_code: string | null;
  provider: string | null;
  model: string | null;
  asset: { bytes: number } | null;
};
type RenderSlide = {
  slide_id: string;
  title: string;
  render_id: string | null;
  review?: { kind: "model" | "manual" } | null;
  native_ratio?: string;
  design_excerpted?: boolean;
  issue?: string;
  candidates: Candidate[];
};
type Board = Versions & {
  content_key: string;
  aspect_ratio: string;
  critic_available: boolean;
  slides: RenderSlide[];
};
type Critic = {
  status: string;
  report?: {
    verdict: "PASS" | "REVISE";
    text_fidelity: string;
    issues: string[];
    correction: string;
  };
};
type CriticAttempt = { slide_id: string; job_id: string; attempt: string; critic_attempt: string };

export function PresentationImageWorkspace({ deck, disabled }: { deck: Deck; disabled: boolean }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [draft, setDraft] = useState<PlannedSlide[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [planConsent, setPlanConsent] = useState(false);
  const [planAttempt, setPlanAttempt] = useState<string | null>(null);
  const [imageConsent, setImageConsent] = useState(false);
  const [batchConsent, setBatchConsent] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [ratioConsent, setRatioConsent] = useState(false);
  const [excerptConsent, setExcerptConsent] = useState(false);
  const [attempts, setAttempts] = useState<Record<string, string>>({});
  const [choice, setChoice] = useState<{ slide_id: string; candidate: Candidate } | null>(null);
  const [criticConsent, setCriticConsent] = useState(false);
  const [criticAttempt, setCriticAttempt] = useState<CriticAttempt | null>(null);
  const [critic, setCritic] = useState<Critic | null>(null);
  const [manualReason, setManualReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [fit, setFit] = useState<"contain" | "crop">("contain");
  const [cropConsent, setCropConsent] = useState(false);
  const active = useRef<AbortController | null>(null);
  const root = `${endpoint}/${deck.id}`;
  const changed = Boolean(
    plan && JSON.stringify(draft) !== JSON.stringify(plan.plan ?? plan.suggestion ?? [])
  );
  const versions = (value: Versions) => ({
    version: value.version,
    deck_version: value.deck_version
  });
  const ready = Boolean(
    board?.slides.length && board.slides.every((slide) => slide.render_id && slide.review)
  );
  useEffect(
    () => () => {
      const controller = active.current;
      active.current = null;
      controller?.abort();
    },
    []
  );
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await operation(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error && cause.message === "CONFLICT"
            ? "Проект изменился или предыдущий этап не сохранён. Проверьте визуальный паспорт и обновите данные."
            : String(cause)
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
        setBatchRunning(false);
      }
    }
  };
  const loadBoard = async (signal: AbortSignal, expectedKey = plan?.content_key) => {
    const data = await api<Board>(`${root}/renders`, { signal });
    if (!expectedKey || data.content_key !== expectedKey) throw Error("CONFLICT");
    if (!signal.aborted) {
      setBoard(data);
      setPlan((old) => (old?.content_key === expectedKey ? { ...old, ...versions(data) } : old));
    }
    return data;
  };
  const refresh = () => {
    if (changed && !window.confirm("Заменить несохранённый план актуальной версией?")) return;
    void run(async (signal) => {
      const data = await api<Plan>(`${root}/plan`, { signal });
      if (signal.aborted) return;
      setPlan(data);
      setDraft(
        data.plan ??
          data.suggestion ??
          deck.slides.map((slide) => ({
            slide_id: slide.id,
            title: slide.title,
            body: slide.body,
            notes: slide.notes,
            direction: "Индивидуальная композиция"
          }))
      );
      setPlanAttempt(null);
      setBoard(null);
      setChoice(null);
      if (data.plan) await loadBoard(signal, data.content_key);
    });
  };
  const edit = (index: number, patch: Partial<PlannedSlide>) =>
    setDraft((old) => old.map((slide, i) => (i === index ? { ...slide, ...patch } : slide)));
  const propose = () =>
    run(async (signal) => {
      if (!plan || !planConsent || disabled) return;
      const attempt = planAttempt ?? crypto.randomUUID();
      setPlanAttempt(attempt);
      const input = { ...versions(plan), attempt };
      const accepted = await api<{ run_id: string }>(`${root}/plan/proposal`, {
        method: "POST",
        signal,
        ...json({ ...input, consent: true })
      });
      await observePresentationRun(accepted.run_id, signal);
      const result = await api<{
        status: string;
        plan?: PlannedSlide[];
        provider?: string;
        model?: string;
      }>(`${root}/plan/proposal/status`, { method: "POST", signal, ...json(input) });
      if (signal.aborted) return;
      if (result.status === "succeeded" && result.plan) {
        setDraft(result.plan);
        setPlanAttempt(null);
        setPlanConsent(false);
        setStatus(
          `Предложение модели ${result.provider ?? ""} / ${result.model ?? ""}. Проверьте и сохраните план.`
        );
      } else {
        setStatus(`Статус предложения: ${result.status}`);
        if (["failed", "cancelled", "invalid_result"].includes(result.status)) {
          setPlanAttempt(null);
          setPlanConsent(false);
        }
      }
    });
  const save = () =>
    run(async (signal) => {
      if (!plan || disabled) return;
      const result = await api<Versions & { content_key: string; plan: PlannedSlide[] }>(
        `${root}/plan`,
        {
          method: "PUT",
          signal,
          ...json({ ...versions(plan), plan: draft })
        }
      );
      if (signal.aborted) return;
      setPlan({ ...plan, ...result });
      setDraft(result.plan);
      setPlanAttempt(null);
      setPlanConsent(false);
      setChoice(null);
      await loadBoard(signal, result.content_key);
      setStatus("План сохранён.");
    });
  const generate = (slide: RenderSlide) =>
    run(async (signal) => {
      if (
        !board ||
        disabled ||
        changed ||
        !imageConsent ||
        !ratioConsent ||
        (slide.design_excerpted && !excerptConsent)
      )
        return;
      const attempt = attempts[slide.slide_id] ?? crypto.randomUUID();
      setAttempts((old) => ({ ...old, [slide.slide_id]: attempt }));
      const response = await api<{ job_id: string }>(
        `${root}/renders/${encodeURIComponent(slide.slide_id)}/generate`,
        {
          method: "POST",
          signal,
          headers: { "content-type": "application/json", "x-kosmora-media-consent": "explicit" },
          body: JSON.stringify({
            ...versions(board),
            attempt,
            consent: true,
            native_ratio_acknowledged: true,
            design_excerpt_acknowledged: excerptConsent
          })
        }
      );
      if (signal.aborted) return;
      setStatus(`Задание принято: ${response.job_id}`);
      const data = await loadBoard(signal);
      if (
        data.slides
          .find((entry) => entry.slide_id === slide.slide_id)
          ?.candidates.some((entry) => entry.attempt === attempt)
      )
        setAttempts((old) => {
          const next = { ...old };
          delete next[slide.slide_id];
          return next;
        });
      setImageConsent(false);
    });
  const missing =
    board?.slides.filter(
      (slide) => !slide.render_id && !slide.issue && slide.candidates.length === 0
    ) ?? [];
  const batch = () =>
    run(async (signal) => {
      if (
        !board ||
        !batchConsent ||
        !ratioConsent ||
        disabled ||
        changed ||
        !missing.length ||
        missing.some((slide) => slide.design_excerpted && !excerptConsent)
      )
        return;
      setBatchConsent(false);
      setBatchRunning(true);
      const captured = board;
      const queue = missing.slice(0, 10);
      for (let i = 0; i < queue.length; i++) {
        signal.throwIfAborted();
        const slide = queue[i]!;
        const current = await api<Board>(`${root}/renders`, { signal });
        if (current.content_key !== captured.content_key || current.version !== captured.version)
          throw Error("CONFLICT");
        const entry = current.slides.find((item) => item.slide_id === slide.slide_id);
        if (!entry || entry.render_id || entry.candidates.length) throw Error("CONFLICT");
        const attempt = attempts[slide.slide_id] ?? crypto.randomUUID();
        setAttempts((old) => ({ ...old, [slide.slide_id]: attempt }));
        const accepted = await api<{ job_id: string; status: string }>(
          `${root}/renders/${encodeURIComponent(slide.slide_id)}/generate`,
          {
            method: "POST",
            signal,
            headers: { "content-type": "application/json", "x-kosmora-media-consent": "explicit" },
            body: JSON.stringify({
              ...versions(captured),
              attempt,
              consent: true,
              native_ratio_acknowledged: true,
              design_excerpt_acknowledged: excerptConsent
            })
          }
        );
        setStatus(`Пакет: ${i + 1}/${queue.length}. Ожидается изображение.`);
        let state = accepted.status;
        for (let poll = 0; ["queued", "running"].includes(state) && poll < 100; poll++) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 1500));
          signal.throwIfAborted();
          const job = await api<{ status: string }>(
            `/api/v1/media/jobs/${encodeURIComponent(accepted.job_id)}`,
            { signal }
          );
          state = job.status;
        }
        await loadBoard(signal, captured.content_key);
        setAttempts((old) => {
          const next = { ...old };
          delete next[slide.slide_id];
          return next;
        });
        if (state !== "done")
          throw Error(
            "Пакет остановлен: задание не завершено успешно. Проверьте статус перед новым запуском."
          );
      }
      setStatus(`Подготовлено вариантов: ${queue.length}. Проверьте и утвердите их отдельно.`);
    });
  const choose = (slide: RenderSlide, candidate: Candidate) => {
    setChoice({ slide_id: slide.slide_id, candidate });
    setCriticAttempt(null);
    setCritic(null);
    setCriticConsent(false);
    setManualReason("");
    setReviewed(false);
  };
  const check = () =>
    run(async (signal) => {
      if (!choice || !board || !criticConsent || disabled || changed) return;
      const input = criticAttempt ?? {
        slide_id: choice.slide_id,
        job_id: choice.candidate.job_id,
        attempt: choice.candidate.attempt,
        critic_attempt: crypto.randomUUID()
      };
      setCriticAttempt(input);
      const body = {
        ...versions(board),
        job_id: input.job_id,
        attempt: input.attempt,
        critic_attempt: input.critic_attempt
      };
      const url = `${root}/renders/${encodeURIComponent(input.slide_id)}/critic`;
      const accepted = await api<{ run_id: string }>(url, {
        method: "POST",
        signal,
        ...json({ ...body, consent: true })
      });
      await observePresentationRun(accepted.run_id, signal);
      const result = await api<Critic>(`${url}/status`, { method: "POST", signal, ...json(body) });
      if (!signal.aborted) setCritic(result);
    });
  const accept = (manual: boolean) =>
    run(async (signal) => {
      if (!board || !choice || !reviewed || disabled || changed) return;
      if (manual ? !manualReason.trim() : critic?.report?.verdict !== "PASS" || !criticAttempt)
        return;
      await api(`${root}/renders/${encodeURIComponent(choice.slide_id)}/accept`, {
        method: "POST",
        signal,
        ...json({
          ...versions(board),
          job_id: choice.candidate.job_id,
          attempt: choice.candidate.attempt,
          reviewed: true,
          ...(manual
            ? { manual_reason: manualReason }
            : { critic_attempt: criticAttempt!.critic_attempt })
        })
      });
      if (signal.aborted) return;
      setChoice(null);
      await loadBoard(signal);
      setStatus("Изображение утверждено.");
    });
  const download = () =>
    run(async (signal) => {
      if (!ready || disabled || changed || (fit === "crop" && !cropConsent)) return;
      if (!board) return;
      const result = await exportImageDeck(deck.id, fit, versions(board), signal);
      if (signal.aborted) return;
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(result.bytes)], {
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        })
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download =
        (result.title.replace(/[^\p{L}\p{N}_.-]+/gu, "-").slice(0, 80) || "presentation") + ".pptx";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus("PPTX собран из утверждённых изображений.");
    });

  const controlsDisabled = disabled || busy;
  return (
    <details
      className={styles.sourcePanel}
      onToggle={(event) => {
        if (event.currentTarget.open && !plan) refresh();
      }}
    >
      <summary>Presentations 2.0 · План, генерация и экспорт</summary>
      <p>
        Сначала сохраните исходный материал, референсы и визуальный паспорт. Число слайдов пока
        задаётся в старом редакторе.
      </p>
      <button type="button" disabled={busy} onClick={refresh}>
        Обновить проект
      </button>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {batchRunning && (
        <button type="button" onClick={() => active.current?.abort()}>
          Остановить новые запросы пакета (текущий может завершиться)
        </button>
      )}
      {plan && (
        <>
          <fieldset disabled={controlsDisabled}>
            <h3>1. План слайдов</h3>
            {plan.preserve_exact && (
              <p>Исходный текст должен сохраниться дословно во всех полях содержания.</p>
            )}
            {plan.issue && (
              <p>
                Локальный план не помещается. Добавьте слайды или вручную отредактируйте содержание.
              </p>
            )}
            {plan.ai_available && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={planConsent}
                    onChange={(event) => setPlanConsent(event.target.checked)}
                  />
                  Разрешаю передать сохранённый материал модели и использовать лимит ИИ
                </label>
                <button
                  type="button"
                  disabled={!planConsent || deck.slides.length > 8}
                  onClick={() => void propose()}
                >
                  {planAttempt ? "Подключиться к планированию" : "Предложить план с ИИ"}
                </button>
              </>
            )}
            <div className={styles.imageWorkflowGrid}>
              {draft.map((slide, index) => (
                <section key={slide.slide_id} className={styles.imageWorkflowItem}>
                  <h4>Слайд {index + 1}</h4>
                  <label>
                    Заголовок
                    <input
                      maxLength={100}
                      value={slide.title}
                      onChange={(event) => edit(index, { title: event.target.value })}
                    />
                  </label>
                  <label>
                    Текст на слайде
                    <textarea
                      rows={5}
                      maxLength={700}
                      value={slide.body}
                      onChange={(event) => edit(index, { body: event.target.value })}
                    />
                  </label>
                  <label>
                    Композиция
                    <textarea
                      rows={2}
                      maxLength={400}
                      value={slide.direction}
                      onChange={(event) => edit(index, { direction: event.target.value })}
                    />
                  </label>
                  <label>
                    Заметки выступающего
                    <textarea
                      rows={3}
                      maxLength={1000}
                      value={slide.notes}
                      onChange={(event) => edit(index, { notes: event.target.value })}
                    />
                  </label>
                </section>
              ))}
            </div>
            <button
              type="button"
              disabled={
                !draft.length ||
                draft.some((slide) => !slide.title.trim() || !slide.direction.trim())
              }
              onClick={() => void save()}
            >
              Сохранить план
            </button>
          </fieldset>
          {board && (
            <fieldset disabled={controlsDisabled || changed}>
              <h3>
                2. Изображения и проверка · {board.slides.filter((slide) => slide.render_id).length}
                /{board.slides.length}
              </h3>
              <button
                type="button"
                onClick={() =>
                  void run(async (signal) => {
                    await loadBoard(signal);
                  })
                }
              >
                Обновить задания
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={imageConsent}
                  onChange={(event) => setImageConsent(event.target.checked)}
                />
                Разрешаю один запрос генерации изображения и списание лимита
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={ratioConsent}
                  onChange={(event) => setRatioConsent(event.target.checked)}
                />
                Понимаю, что исходный формат провайдера отличается от формата презентации
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={excerptConsent}
                  onChange={(event) => setExcerptConsent(event.target.checked)}
                />
                Разрешаю использовать сокращённое описание длинных полей дизайна
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={batchConsent}
                  onChange={(event) => setBatchConsent(event.target.checked)}
                />
                Разрешаю до {Math.min(10, missing.length)} новых запросов для недостающих вариантов
              </label>
              <button
                type="button"
                disabled={
                  !batchConsent ||
                  !ratioConsent ||
                  !missing.length ||
                  missing.some((slide) => slide.design_excerpted && !excerptConsent)
                }
                onClick={() => void batch()}
              >
                Сгенерировать недостающие варианты (до 10)
              </button>
              <div className={styles.imageWorkflowGrid}>
                {board.slides.map((slide) => (
                  <section key={slide.slide_id} className={styles.imageWorkflowItem}>
                    <h4>{slide.title}</h4>
                    {slide.render_id && (
                      <img alt={slide.title} src={`${root}/renders/${slide.render_id}/image`} />
                    )}
                    {slide.review && (
                      <small>
                        {slide.review.kind === "model"
                          ? "Проверено моделью и пользователем"
                          : "Ручная проверка"}
                      </small>
                    )}
                    {slide.issue && <p>Генерация недоступна: {slide.issue}</p>}
                    <button
                      type="button"
                      disabled={
                        Boolean(slide.issue) ||
                        !imageConsent ||
                        !ratioConsent ||
                        Boolean(slide.design_excerpted && !excerptConsent) ||
                        slide.candidates.some(
                          (item) => item.status === "queued" || item.status === "running"
                        )
                      }
                      onClick={() => void generate(slide)}
                    >
                      {attempts[slide.slide_id]
                        ? "Повторить подключение к запросу"
                        : "Сгенерировать вариант"}
                    </button>
                    {slide.candidates.map((candidate) => (
                      <div key={candidate.job_id}>
                        {candidate.status === "done" && (
                          <img
                            alt="Вариант слайда"
                            src={`/api/v1/media/assets/${candidate.job_id}`}
                          />
                        )}
                        <p>
                          {candidate.status}
                          {candidate.error_code ? ` · ${candidate.error_code}` : ""}
                        </p>
                        {candidate.status === "done" && (
                          <button type="button" onClick={() => choose(slide, candidate)}>
                            Проверить вариант
                          </button>
                        )}
                      </div>
                    ))}
                  </section>
                ))}
              </div>
              {choice && (
                <section className={styles.imageWorkflowItem}>
                  <h4>Проверка выбранного варианта</h4>
                  <img
                    alt="Кандидат для проверки"
                    src={`/api/v1/media/assets/${choice.candidate.job_id}`}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={criticConsent}
                      onChange={(event) => setCriticConsent(event.target.checked)}
                    />
                    Разрешаю анализ этого изображения моделью
                  </label>
                  <button
                    type="button"
                    disabled={
                      !board.critic_available ||
                      !criticConsent ||
                      (choice.candidate.asset?.bytes ?? Infinity) > 1_000_000 ||
                      critic?.report !== undefined
                    }
                    onClick={() => void check()}
                  >
                    {criticAttempt ? "Подключиться к проверке" : "Запустить Visual Critic"}
                  </button>
                  {critic && (
                    <p>
                      Статус: {critic.status} · {critic.report?.verdict}
                    </p>
                  )}
                  {critic?.report && (
                    <>
                      <ul>
                        {critic.report.issues.map((issue, i) => (
                          <li key={i}>{issue}</li>
                        ))}
                      </ul>
                      <p>{critic.report.correction}</p>
                    </>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={reviewed}
                      onChange={(event) => setReviewed(event.target.checked)}
                    />
                    Я проверил изображение, текст и важные области
                  </label>
                  <button
                    type="button"
                    disabled={!reviewed || critic?.report?.verdict !== "PASS"}
                    onClick={() => void accept(false)}
                  >
                    Утвердить после Visual Critic
                  </button>
                  <label>
                    Причина ручного утверждения
                    <textarea
                      rows={2}
                      maxLength={400}
                      value={manualReason}
                      onChange={(event) => setManualReason(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!reviewed || !manualReason.trim()}
                    onClick={() => void accept(true)}
                  >
                    Утвердить вручную
                  </button>
                </section>
              )}
              <h3>3. Экспорт</h3>
              <label>
                Адаптация изображения
                <select
                  value={fit}
                  onChange={(event) => {
                    setFit(event.target.value === "crop" ? "crop" : "contain");
                    setCropConsent(false);
                  }}
                >
                  <option value="contain">Вписать целиком</option>
                  <option value="crop">Заполнить с обрезкой</option>
                </select>
              </label>
              {fit === "crop" && (
                <label>
                  <input
                    type="checkbox"
                    checked={cropConsent}
                    onChange={(event) => setCropConsent(event.target.checked)}
                  />
                  Понимаю, что края могут быть обрезаны
                </label>
              )}
              <p>
                Текст на изображениях не редактируется в PowerPoint. Заметки выступающего
                сохраняются.
              </p>
              <button
                type="button"
                disabled={!ready || (fit === "crop" && !cropConsent)}
                onClick={() => void download()}
              >
                Скачать презентацию PPTX
              </button>
            </fieldset>
          )}
          {changed && <p>Сохраните план перед генерацией или экспортом.</p>}
        </>
      )}
    </details>
  );
}
