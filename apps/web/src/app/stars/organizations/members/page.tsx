"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  OrganizationMembership,
  OrganizationMemberPage,
  OrganizationMemberWorkspace,
  SharedOrganizationMemoryPage
} from "@cosmora/contracts";
import { MemberRequestError, membershipRequest } from "../organization-members";
import styles from "../organization.module.css";

const endpoint = "/api/v1/stars/organization-memberships";
const membershipUrl = (id: string) => endpoint + "/" + encodeURIComponent(id);

async function readWorkspace(id: string, signal: AbortSignal, before?: number) {
  const view = await membershipRequest<OrganizationMemberWorkspace>(
    membershipUrl(id) + "/workspace" + (before ? "?before=" + before : ""),
    signal
  );
  if (
    view.membership.id !== id ||
    view.membership.status !== "active" ||
    view.execution_enabled !== false
  )
    throw Error("SCOPE_MISMATCH");
  return view;
}

export default function MyMembershipsPage() {
  const [page, setPage] = useState<OrganizationMemberPage>({ items: [], next_cursor: null });
  const [workspace, setWorkspace] = useState<OrganizationMemberWorkspace | null>(null);
  const [memory, setMemory] = useState<SharedOrganizationMemoryPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const refreshPending = useRef(false);
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  const run = useCallback(async (fn: (signal: AbortSignal) => Promise<void>) => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      await fn(signal);
    } catch (error) {
      if (!signal.aborted) {
        setWorkspace(null);
        setMemory(null);
        setPage({ items: [], next_cursor: null });
        setIssue(
          error instanceof MemberRequestError && [401, 403, 404, 410, 423].includes(error.status)
            ? "Доступ к должности больше недоступен. Обновите приглашения."
            : "Доступ или операция не подтверждены. Обновите список приглашений."
        );
      }
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  }, []);
  const memberId = workspace?.membership.id;
  const memoryOpen = memory !== null;
  useEffect(() => {
    if (!memberId) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (lock.current) {
        refreshPending.current = true;
        return;
      }
      refreshPending.current = false;
      void run(async (signal) => {
        // Hide previously granted data while the server rechecks the membership.
        const view = await readWorkspace(memberId, signal);
        const shared = memoryOpen
          ? await membershipRequest<SharedOrganizationMemoryPage>(
              membershipUrl(memberId) + "/memory",
              signal
            )
          : null;
        if (!signal.aborted) {
          setWorkspace(view);
          setMemory(shared);
        }
      });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // A focus change during a user's request still schedules a fresh check.
    if (!busy && refreshPending.current) refresh();
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [memberId, memoryOpen, run, busy]);
  const load = (after?: string) =>
    void run(async (signal) => {
      setWorkspace(null);
      setMemory(null);
      const next = await membershipRequest<OrganizationMemberPage>(
        endpoint + (after ? "?after=" + encodeURIComponent(after) : ""),
        signal
      );
      if (!signal.aborted)
        setPage((old) => ({
          items: after
            ? [...old.items, ...next.items.filter((m) => !old.items.some((x) => x.id === m.id))]
            : next.items,
          next_cursor: next.next_cursor
        }));
    });
  const open = (m: OrganizationMembership, before?: number) =>
    void run(async (signal) => {
      setMemory(null);
      const next = await readWorkspace(m.id, signal, before);
      if (signal.aborted) return;
      setWorkspace((old) => ({
        ...next,
        messages:
          before && old?.membership.id === m.id
            ? [...old.messages, ...next.messages]
            : next.messages
      }));
    });
  const loadMemory = (m: OrganizationMembership, after?: string) =>
    void run(async (signal) => {
      const next = await membershipRequest<SharedOrganizationMemoryPage>(
        endpoint +
          "/" +
          encodeURIComponent(m.id) +
          "/memory" +
          (after ? "?after=" + encodeURIComponent(after) : ""),
        signal
      );
      if (!signal.aborted)
        setMemory((old) => ({
          items:
            after && old
              ? [...old.items, ...next.items.filter((e) => !old.items.some((x) => x.id === e.id))]
              : next.items,
          next_cursor: next.next_cursor
        }));
    });
  return (
    <main className={styles.page}>
      <Link href="/stars/organizations">← Организации</Link>
      <h1>Мои приглашения и должности</h1>
      <p>
        Принятие приглашения открывает только собственную должность и её новые входящие сообщения. В
        рабочей области также видны корпоративные знания, которыми поделился владелец.
      </p>
      <button type="button" disabled={busy} onClick={() => load()}>
        Обновить приглашения
      </button>
      {issue && (
        <p role="alert" className={styles.notice}>
          {issue}
        </p>
      )}
      {page.items.map((m) => (
        <section key={m.id} className={styles.panel}>
          <h2>
            {m.organization_name} · {m.assignment_title}
          </h2>
          <p>
            Пригласил: {m.invited_by} · Версия структуры {m.organization_version}
          </p>
          {m.status === "invited" && (
            <>
              <p>Срок принятия: {m.expires_at}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async (signal) => {
                    const next = await membershipRequest<OrganizationMembership>(
                      endpoint + "/" + encodeURIComponent(m.id) + "/accept",
                      signal,
                      "POST",
                      { confirm: true }
                    );
                    if (signal.aborted) return;
                    if (next.id !== m.id || next.status !== "active")
                      throw Error("RECEIPT_MISMATCH");
                    setPage((old) => ({
                      ...old,
                      items: old.items.map((x) => (x.id === m.id ? next : x))
                    }));
                  })
                }
              >
                Принять приглашение
              </button>
            </>
          )}
          {m.status === "active" && (
            <button type="button" disabled={busy} onClick={() => open(m)}>
              Открыть должность
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm("Отказаться от приглашения или покинуть должность?")) return;
              void run(async (signal) => {
                const next = await membershipRequest<OrganizationMembership>(
                  endpoint + "/" + encodeURIComponent(m.id),
                  signal,
                  "DELETE"
                );
                if (signal.aborted) return;
                if (next.id !== m.id || next.status !== "revoked") throw Error("RECEIPT_MISMATCH");
                setWorkspace(null);
                setMemory(null);
                setPage((old) => ({ ...old, items: old.items.filter((x) => x.id !== m.id) }));
              });
            }}
          >
            Покинуть должность / отказаться
          </button>
        </section>
      ))}
      {page.next_cursor && (
        <button type="button" disabled={busy} onClick={() => load(page.next_cursor!)}>
          Ещё приглашения
        </button>
      )}
      {workspace && !busy && (
        <section className={styles.panel}>
          <h2>
            {workspace.organization_name} · {workspace.assignment_title}
          </h2>
          <p>{workspace.department_name}</p>
          <h3>Доступные корпоративные знания</h3>
          <button type="button" disabled={busy} onClick={() => loadMemory(workspace.membership)}>
            Обновить доступные знания
          </button>
          {memory?.items.map((entry) => (
            <div key={entry.id}>
              <strong>{entry.title}</strong>
              <p>{entry.content}</p>
              <small>Запись владельца · v{entry.version}</small>
            </div>
          ))}
          {memory && memory.next_cursor && (
            <button
              type="button"
              disabled={busy}
              onClick={() => loadMemory(workspace.membership, memory.next_cursor!)}
            >
              Ещё знания
            </button>
          )}

          <button type="button" disabled={busy} onClick={() => open(workspace.membership)}>
            Обновить входящие
          </button>
          {workspace.messages.map((m) => (
            <div key={m.sequence}>
              <small>{m.created_at}</small>
              <p>{m.text}</p>
            </div>
          ))}
          {workspace.next_cursor !== null && (
            <button
              type="button"
              disabled={busy}
              onClick={() => open(workspace.membership, workspace.next_cursor!)}
            >
              Ранее
            </button>
          )}
        </section>
      )}
    </main>
  );
}
