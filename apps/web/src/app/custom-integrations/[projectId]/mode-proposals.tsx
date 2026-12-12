"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./builder.module.css";
import { ProposalHandoff } from "./execution";

type Mode = "chat" | "project_chat";
type Saved = {
  revision: number;
  state: string;
  draft: {
    connector_id: string;
    draft_sha256: string;
    operations: { id: string; method: string; path: string }[];
  };
};
type Grant = {
  connector_id: string;
  mode: Mode;
  revision: number;
  generation: string;
  operations: string[];
  available: boolean;
};
type Proposal = {
  connector_id: string;
  mode: Mode;
  generation: string;
  proposal_id: string;
  operation_id: string;
};
type Inventory = { grants: Grant[]; proposals: Proposal[]; execution_enabled: false };
const label = (mode: Mode) => (mode === "chat" ? "Chat" : "Чат проекта");

async function request<T>(
  path: string,
  signal: AbortSignal,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    cache: "no-store",
    ...(method === "GET"
      ? {}
      : {
          headers: {
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            "x-kosmora-integration-consent": "explicit"
          }
        }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) throw Error(String(response.status));
  return (await response.json()) as T;
}

export function ModeProposals({ projectId, saved }: { projectId: string; saved: Saved | null }) {
  const path = "/api/v1/projects/" + encodeURIComponent(projectId) + "/integrations/custom-mode";
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [mode, setMode] = useState<Mode>("chat");
  const [selected, setSelected] = useState<string[]>([]);
  const [consent, setConsent] = useState(false);
  const [detail, setDetail] = useState<{
    generation: string;
    proposal: {
      proposal_id: string;
      connector_id: string;
      revision: number;
      operation_id: string;
      execution_authorized: false;
    };
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<Inventory>(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setInventory(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Доступ к настройкам режимов не подтверждён.");
      });
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [path]);

  async function refresh(signal: AbortSignal) {
    const value = await request<Inventory>(path, signal);
    signal.throwIfAborted();
    setInventory(value);
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice("");
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(
          error instanceof Error && error.message === "403"
            ? "Необходимо войти с MFA и явно подтвердить разрешение."
            : "Действие не завершено. Обновите список и проверьте доступ."
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function enable() {
    if (
      !saved ||
      saved.state !== "draft" ||
      !inventory ||
      !consent ||
      selected.length < 1 ||
      selected.length > 8
    )
      return;
    const previous = inventory.grants.find(
      (row) => row.connector_id === saved.draft.connector_id && row.mode === mode
    );
    setConsent(false);
    void run(async (signal) => {
      await request(path + "/grants", signal, "PUT", {
        connector_id: saved.draft.connector_id,
        mode,
        revision: saved.revision,
        draft_sha256: saved.draft.draft_sha256,
        operations: selected,
        expected_generation: previous?.generation ?? null,
        lifetime_seconds: 3600
      });
      signal.throwIfAborted();
      setNotice("Разрешено создавать только предложения на один час.");
      await refresh(signal);
    });
  }

  return (
    <section className={styles.panel} aria-label="Интеграции в режимах">
      <h2>Интеграции в режимах</h2>
      <p>
        Chat и чат проекта могут подготовить предложение по явно выбранным операциям. Это не доступ
        к удалённому сервису и не разрешение на выполнение. Koscode, Work, Stars и автоматизации
        пока не подключены к этому механизму.
      </p>
      <p role="status">{notice}</p>
      <button type="button" disabled={busy} onClick={() => void run(refresh)}>
        Обновить разрешения и предложения
      </button>
      {saved?.state === "draft" && inventory && (
        <fieldset className={styles.form} disabled={busy}>
          <legend>
            Разрешить предложения: {saved.draft.connector_id}, v{saved.revision}
          </legend>
          <label>
            Режим
            <select
              value={mode}
              onChange={(event) => {
                setMode(event.target.value === "project_chat" ? "project_chat" : "chat");
                setConsent(false);
              }}
            >
              <option value="chat">Chat</option>
              <option value="project_chat">Чат проекта</option>
            </select>
          </label>
          {saved.draft.operations.map((op) => (
            <label key={op.id}>
              <input
                type="checkbox"
                checked={selected.includes(op.id)}
                disabled={selected.length >= 8 && !selected.includes(op.id)}
                onChange={(event) => {
                  setSelected((old) =>
                    event.target.checked ? [...old, op.id] : old.filter((id) => id !== op.id)
                  );
                  setConsent(false);
                }}
              />
              {op.method} {op.path}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            Разрешаю модели выбранного режима видеть эти операции и сохранять предложения в проекте
            в течение одного часа.
          </label>
          <button type="button" disabled={!consent || !selected.length} onClick={enable}>
            Разрешить предложения
          </button>
        </fieldset>
      )}
      <h3>Разрешения</h3>
      {inventory?.grants.map((grant) => (
        <div key={grant.generation} className={styles.row}>
          <span>
            {grant.connector_id} · {label(grant.mode)} · v{grant.revision} ·{" "}
            {grant.available ? "активно" : "истекло"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm("Отозвать разрешение и удалить связанные предложения?")) return;
              void run(async (signal) => {
                await request(
                  path + "/grants/" + encodeURIComponent(grant.generation),
                  signal,
                  "DELETE"
                );
                signal.throwIfAborted();
                setDetail(null);
                await refresh(signal);
              });
            }}
          >
            Отозвать режим
          </button>
        </div>
      ))}
      <h3>Предложения владельцу</h3>
      {inventory?.proposals.map((proposal) => (
        <div key={proposal.generation + "/" + proposal.proposal_id} className={styles.row}>
          <span>
            {proposal.connector_id} · {label(proposal.mode)} · {proposal.operation_id}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                const value = await request<NonNullable<typeof detail>["proposal"]>(
                  path +
                    "/proposals/" +
                    encodeURIComponent(proposal.generation) +
                    "/" +
                    encodeURIComponent(proposal.proposal_id),
                  signal
                );
                signal.throwIfAborted();
                setDetail({ generation: proposal.generation, proposal: value });
              })
            }
          >
            Проверить предложение
          </button>
        </div>
      ))}
      {detail !== null && (
        <>
          <p>План для ручной проверки. Внешний запрос не отправлен.</p>
          <pre>{JSON.stringify(detail.proposal, null, 2)}</pre>
          {detail.proposal.execution_authorized === false &&
            typeof detail.proposal.proposal_id === "string" && (
              <ProposalHandoff
                key={detail.generation + ":" + detail.proposal.proposal_id}
                projectId={projectId}
                generation={detail.generation}
                proposal={detail.proposal}
              />
            )}
        </>
      )}
    </section>
  );
}
