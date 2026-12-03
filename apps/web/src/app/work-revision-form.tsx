"use client";

import { useState } from "react";

type RevisionDraft = { text: string; version: number };

function readDraft(key: string | null): RevisionDraft | null {
  if (!key) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as RevisionDraft | null;
    return value &&
      typeof value.text === "string" &&
      value.text.length <= 2000 &&
      Number.isSafeInteger(value.version) &&
      value.version >= 1
      ? value
      : null;
  } catch {
    return null;
  }
}

function saveDraft(key: string | null, draft: RevisionDraft | null) {
  if (!key) return;
  try {
    if (draft?.text) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    // The open form still keeps its draft if browser storage is unavailable.
  }
}

export function WorkRevisionForm({
  version,
  draftKey,
  busy,
  revise
}: {
  version: number;
  draftKey: string | null;
  busy: boolean;
  revise: (feedback: string, version: number) => Promise<boolean>;
}) {
  const [restored] = useState(() => readDraft(draftKey));
  const [draft, setDraft] = useState<RevisionDraft | null>(restored);
  function update(next: RevisionDraft | null) {
    setDraft(next);
    saveDraft(draftKey, next);
  }
  async function confirm() {
    if (!draft || !(await revise(draft.text.trim(), draft.version))) return;
    const stored = readDraft(draftKey);
    if (stored?.text === draft.text && stored.version === draft.version) saveDraft(draftKey, null);
    setDraft((current) => (current === draft ? null : current));
  }
  return (
    <details open={restored ? true : undefined}>
      <summary>Доработать результат</summary>
      <label className="manager-work-field">
        Замечания к результату
        <textarea
          aria-label="Замечания к результату"
          value={draft?.text ?? ""}
          disabled={busy}
          maxLength={2000}
          onChange={(event) => {
            const text = event.target.value;
            update(text ? { text, version: draft?.version ?? version } : null);
          }}
        />
      </label>
      <button
        type="button"
        className="manager-work-action"
        disabled={busy || !draft?.text.trim()}
        onClick={() => void confirm()}
      >
        Создать доработку
      </button>
      {draft && draft.version !== version && (
        <p role="status">
          Версия результата изменилась. Повтор отправит замечания к версии {draft.version}.{" "}
          <button type="button" disabled={busy} onClick={() => update({ ...draft, version })}>
            Использовать текущую версию
          </button>
        </p>
      )}
    </details>
  );
}
