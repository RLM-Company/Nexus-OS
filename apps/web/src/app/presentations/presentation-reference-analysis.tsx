"use client";

import { useEffect, useRef, useState } from "react";
import { api, endpoint, json } from "./client";

type Analysis = {
  palette: string[];
  typography: string;
  composition: string;
  imagery: string;
  textures: string;
  style: string;
  uncertainty: string;
};
export type ApprovedAnalysis = {
  run_id: string;
  fingerprint: string;
  provider: string;
  model: string;
  analysis: Analysis;
};
type Proposal = { status: string; run_id: string } & Partial<ApprovedAnalysis>;

function Report({ report }: { report: ApprovedAnalysis }) {
  const { analysis } = report;
  return (
    <div>
      <p>
        Модель: {report.provider} / {report.model}
      </p>
      <p>Приблизительная палитра: {analysis.palette.join(", ")}</p>
      <dl>
        <dt>Типографика</dt>
        <dd>{analysis.typography}</dd>
        <dt>Композиция</dt>
        <dd>{analysis.composition}</dd>
        <dt>Иллюстрации</dt>
        <dd>{analysis.imagery}</dd>
        <dt>Текстуры</dt>
        <dd>{analysis.textures}</dd>
        <dt>Стиль</dt>
        <dd>{analysis.style}</dd>
        <dt>Неопределённость</dt>
        <dd>{analysis.uncertainty}</dd>
      </dl>
    </div>
  );
}

export function PresentationReferenceAnalysis({
  deckId,
  version,
  selectedCount,
  approved,
  disabled,
  onApproved
}: {
  deckId: string;
  version: number;
  selectedCount: number;
  approved: ApprovedAnalysis | null;
  disabled: boolean;
  onApproved: () => void;
}) {
  const [attempt, setAttempt] = useState<string | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const url = `${endpoint}/${deckId}/references/analysis`;
  useEffect(() => () => active.current?.abort(), []);

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      await operation(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(String(cause));
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  };
  const lookup = async (id: string, signal: AbortSignal) => {
    const query = new URLSearchParams({ version: String(version), attempt: id });
    const result = await api<Proposal>(`${url}?${query}`, { signal });
    if (!signal.aborted) setProposal(result);
  };
  const start = () =>
    run(async (signal) => {
      if (!consent || disabled || selectedCount < 1 || selectedCount > 2 || version < 1) return;
      const id = attempt ?? crypto.randomUUID();
      setAttempt(id);
      const accepted = await api<{ run_id: string }>(url, {
        method: "POST",
        signal,
        ...json({ version, attempt: id, consent: true })
      });
      // Reuse the canonical run stream; no duplicate model request on reconnect.
      const stream = await fetch(
        `/api/v1/chat-runs/${encodeURIComponent(accepted.run_id)}/events`,
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
        }
      );
      if (!stream.ok || !stream.body) throw Error("Не удалось подключиться к анализу.");
      const reader = stream.body.getReader();
      try {
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value?.length ?? 0;
          if (total > 2_000_000) {
            await reader.cancel();
            throw Error("Ответ слишком большой. Проверьте статус анализа.");
          }
        }
      } finally {
        reader.releaseLock();
      }
      await lookup(id, signal);
    });
  const approve = () =>
    run(async (signal) => {
      if (!attempt || disabled || proposal?.status !== "succeeded") return;
      await api(`${url}/approve`, {
        method: "POST",
        signal,
        ...json({ version, attempt, reviewed: true })
      });
      if (!signal.aborted) onApproved();
    });

  const report =
    proposal?.status === "succeeded" &&
    proposal.analysis &&
    proposal.provider &&
    proposal.model &&
    proposal.fingerprint
      ? {
          run_id: proposal.run_id,
          fingerprint: proposal.fingerprint,
          provider: proposal.provider,
          model: proposal.model,
          analysis: proposal.analysis
        }
      : null;

  return (
    <section aria-label="Анализ референсов">
      <h3>Анализ дизайна</h3>
      {approved && (
        <>
          <p>Утверждённый анализ</p>
          <Report report={approved} />
        </>
      )}
      <p>Сохраните выбор одного или двух образцов. ИИ предложит описание их визуального стиля.</p>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy || disabled}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Разрешаю передать выбранные изображения модели и использовать лимит ИИ
      </label>
      <button
        type="button"
        disabled={
          busy || disabled || !consent || selectedCount < 1 || selectedCount > 2 || version < 1
        }
        onClick={() => void start()}
      >
        {busy ? "Обработка…" : attempt ? "Подключиться к анализу" : "Проанализировать референсы"}
      </button>
      {attempt && (
        <button
          type="button"
          disabled={busy || disabled}
          onClick={() => void run((signal) => lookup(attempt, signal))}
        >
          Проверить результат
        </button>
      )}
      {proposal && <p role="status">Статус анализа: {proposal.status}</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <Report report={report} />
          <button type="button" disabled={busy || disabled} onClick={() => void approve()}>
            Утвердить анализ
          </button>
        </>
      )}
    </section>
  );
}
