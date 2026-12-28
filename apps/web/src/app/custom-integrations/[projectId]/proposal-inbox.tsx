"use client";
import { useEffect, useState } from "react";
import { ProposalHandoff, type Review } from "./execution";
import { matchesReview, type ProposalEntry } from "./proposal-review";
import styles from "./builder.module.css";

type Mode = "chat" | "project_chat" | "stars";
type Entry = ProposalEntry & { mode: Mode; subject_id: string };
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
    void read<Review>(
      base(project) +
        "/proposals/" +
        encodeURIComponent(entry.generation) +
        "/" +
        encodeURIComponent(entry.proposal_id),
      controller.signal
    )
      .then((value) => {
        if (!matchesReview(project, entry, value)) throw Error("PROPOSAL_CHANGED");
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
