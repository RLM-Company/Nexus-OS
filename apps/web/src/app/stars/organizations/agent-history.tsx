"use client";

import { useEffect, useRef, useState } from "react";
import type { OrganizationAgentHistoryPage, StarsOrganization } from "@cosmora/contracts";
import { membershipRequest, MemberRequestError } from "./organization-members";
import { Face } from "./cosmos";

const avatarReplacer = (key: string, value: unknown) =>
  key === "skin" && typeof value === "string" && value.startsWith("data:image/webp;base64,")
    ? "Пользовательский аватар (WebP)"
    : value;

export function AgentHistory({
  organization,
  participantId,
  onAccessLost
}: {
  organization: StarsOrganization;
  participantId: string;
  onAccessLost: () => void;
}) {
  const [page, setPage] = useState<OrganizationAgentHistoryPage>({ items: [], next_cursor: null });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const life = useRef<AbortController | null>(null);
  const lock = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, []);
  const load = async (before?: number) => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      const result = await membershipRequest<OrganizationAgentHistoryPage>(
        "/api/v1/stars/organizations/" +
          encodeURIComponent(organization.team_scope) +
          "/agents/" +
          encodeURIComponent(participantId) +
          "/history" +
          (before === undefined ? "" : "?before=" + before),
        signal
      );
      if (signal.aborted) return;
      setPage((old) => ({
        items: before === undefined ? result.items : [...old.items, ...result.items],
        next_cursor: result.next_cursor
      }));
      setLoaded(true);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof MemberRequestError && [401, 403, 404, 410, 423].includes(error.status))
        onAccessLost();
      else setIssue("Не удалось загрузить историю. Повторите запрос.");
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  return (
    <section aria-label="История конфигурации агента">
      <button className="button subtle" type="button" disabled={busy} onClick={() => void load()}>
        {loaded ? "Обновить историю" : "Показать историю конфигурации"}
      </button>
      {issue && <p role="alert">{issue}</p>}
      {loaded && !page.items.length && (
        <p className="description">На загруженных версиях изменений агента нет.</p>
      )}
      {page.items.map((item) => (
        <details key={item.version} className="advanced">
          <summary>
            Версия {item.version} · {new Date(item.changed_at).toLocaleString("ru")} ·{" "}
            {item.before === null
              ? "Создание"
              : item.after?.participant.archived && !item.before.participant.archived
                ? "Архивирование"
                : !item.after?.participant.archived && item.before.participant.archived
                  ? "Восстановление"
                  : item.after?.participant.status === "retired"
                    ? "Удаление из активного состава"
                    : "Изменение конфигурации"}
          </summary>
          <p>Автор: {item.changed_by}</p>
          <p>До</p>
          {item.before?.participant.appearance && (
            <Face look={item.before.participant.appearance} />
          )}
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {item.before ? JSON.stringify(item.before, avatarReplacer, 2) : "Агент ещё не создан"}
          </pre>
          <p>После</p>
          {item.after?.participant.appearance && <Face look={item.after.participant.appearance} />}
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {item.after ? JSON.stringify(item.after, avatarReplacer, 2) : "Нет записи"}
          </pre>
        </details>
      ))}
      {page.next_cursor !== null && (
        <button
          className="button subtle"
          type="button"
          disabled={busy}
          onClick={() => void load(page.next_cursor!)}
        >
          Более ранние версии
        </button>
      )}
    </section>
  );
}
