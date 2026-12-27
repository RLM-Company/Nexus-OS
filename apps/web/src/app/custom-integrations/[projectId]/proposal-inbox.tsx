"use client";
import { useEffect, useState } from "react";
import { ProposalHandoff, type Review } from "./execution";
import styles from "./builder.module.css";

type Mode = "chat" | "project_chat" | "stars";
type Entry = {
  mode: Mode;
  subject_id: string;
  generation: string;
  proposal_id: string;
  connector_id: string;
  operation_id: string;
  variant_count?: number;
};
const base = (project: string) =>
  "/api/v1/projects/" + encodeURIComponent(project) + "/integrations/custom-mode";

async function read<T>(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (!response.ok) throw Error("PROPOSAL_UNAVAILABLE");
  const result = (await response.json()) as T;
  signal.throwIfAborted();
  return result;
}

// One metadata read per completed turn or graph revision, never per message.
// Only fetch the actual fields after the owner opens a specific proposal.
export function useProposalInbox(
  project: string | null | undefined,
  mode: Mode,
  revision: string | undefined | null
) {
  const key = JSON.stringify([project, mode, revision]);
  const [snapshot, setSnapshot] = useState<{ key: string; items: Entry[] }>();
  useEffect(() => {
    if (!project || !revision) return;
    const controller = new AbortController();
    void read<{ proposals: Entry[] }>(base(project), controller.signal)
      .then((result) => {
        const items = result.proposals.filter(
          (p) => p.mode === mode && p.proposal_id && p.generation
        );
        if (!controller.signal.aborted) setSnapshot({ key, items });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSnapshot({ key, items: [] });
      });
    return () => controller.abort();
  }, [key, project, mode, revision]);
  return (id: string | null | undefined) => {
    if (!project || !id || snapshot?.key !== key) return null;
    return snapshot.items
      .filter((p) => (mode === "stars" ? p.subject_id : p.proposal_id) === id)
      .map((entry) => (
        <ProposalCard
          key={project + "/" + entry.generation + "/" + entry.proposal_id}
          project={project}
          entry={entry}
        />
      ));
  };
}

function ProposalCard({ project, entry }: { project: string; entry: Entry }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Review | "unavailable" | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void read<Review & { mode: Mode; subject_id: string }>(
      base(project) +
        "/proposals/" +
        encodeURIComponent(entry.generation) +
        "/" +
        encodeURIComponent(entry.proposal_id),
      controller.signal
    )
      .then((value) => {
        if (
          value.proposal_id !== entry.proposal_id ||
          value.mode !== entry.mode ||
          value.connector_id !== entry.connector_id ||
          value.operation_id !== entry.operation_id ||
          value.subject_id !== entry.subject_id ||
          value.execution_authorized !== false ||
          !value.plan ||
          (entry.variant_count === 2) !== Boolean(value.alternative_plan)
        )
          throw Error("PROPOSAL_CHANGED");
        if (!controller.signal.aborted) setDetail(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetail("unavailable");
      });
    return () => controller.abort();
  }, [entry, open, project]);
  return (
    <details
      className={styles.workspace + " " + styles.inbox}
      onToggle={(event) => {
        const visible = event.currentTarget.open;
        if (!visible) setDetail(null);
        setOpen(visible);
      }}
    >
      <summary>
        {entry.variant_count === 2 ? "Сравнить два варианта" : "Проверить предложение"} ·{" "}
        {entry.connector_id}
      </summary>
      {open &&
        (detail === "unavailable" ? (
          <p role="status">Предложение недоступно. Проверьте доступ в интеграциях.</p>
        ) : detail ? (
          <ProposalHandoff projectId={project} generation={entry.generation} proposal={detail} />
        ) : (
          <p role="status">Загружаю предложение…</p>
        ))}
    </details>
  );
}
