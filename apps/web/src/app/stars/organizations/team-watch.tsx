"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StarsWatchState, StarsWatchCadence, StarsWatchItem } from "@cosmora/contracts";
import { membershipRequest, MemberRequestError } from "./organization-members";
import { workLink } from "./chat-room";
import { WorkspaceIcon } from "../../workspace-icons";

type Change = { cadence: StarsWatchCadence } | { action: "snooze" | "dismiss"; id: string };
type Props = {
  base: string;
  version: number;
  disabled: boolean;
  name: (id: string) => string;
  onSchedule: (() => void) | undefined;
  onDiscuss: (item: StarsWatchItem) => void;
  onAccessLost: () => void;
};
export function TeamWatch({
  base,
  version,
  disabled,
  name,
  onSchedule,
  onDiscuss,
  onAccessLost
}: Props) {
  const [state, setState] = useState<StarsWatchState | null>(null);
  const [expanded, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const lock = useRef<"read" | "write" | null>(null);
  const reading = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const life = useRef<AbortController | null>(null);
  const lost = useRef(onAccessLost);
  useEffect(() => {
    lost.current = onAccessLost;
  }, [onAccessLost]);

  const request = useCallback(
    async (change?: Change, expected?: number) => {
      const lifetime = life.current?.signal;
      if (!lifetime || lifetime.aborted || lock.current === "write" || (!change && lock.current))
        return;
      // A user action supersedes a background read, never an in-flight write.
      reading.current?.abort();
      reading.current = change ? null : new AbortController();
      const signal = reading.current
        ? AbortSignal.any([lifetime, reading.current.signal])
        : lifetime;
      lock.current = change ? "write" : "read";
      if (change) setBusy(true);
      try {
        const isAction = change && "id" in change;
        const next = await membershipRequest<StarsWatchState>(
          base + "/watch" + (isAction ? "/" + encodeURIComponent(change.id) : ""),
          signal,
          change ? (isAction ? "POST" : "PUT") : "GET",
          change
            ? {
                expected_organization_version: version,
                expected_version: expected,
                ...(isAction ? { action: change.action } : { cadence: change.cadence })
              }
            : undefined
        );
        if (signal.aborted) return;
        if (next.organization_version !== version) throw new MemberRequestError(409);
        setState(next);
        setProblem("");
      } catch (error) {
        if (signal.aborted) return;
        setState(null);
        if (change) expand(true);
        if (error instanceof MemberRequestError && [401, 403, 410, 423].includes(error.status))
          lost.current();
        else
          setProblem(
            error instanceof MemberRequestError && error.status === 409
              ? "Состояние изменилось. Обновите список перед следующим действием."
              : "Не удалось проверить инициативы. Обновите список."
          );
      } finally {
        if (!signal.aborted) {
          lock.current = null;
          setBusy(false);
        }
      }
    },
    [base, version]
  );
  useEffect(() => {
    const c = new AbortController();
    life.current = c;
    lock.current = null;
    const refresh = () => {
      if (!document.hidden) void request();
    };
    refresh();
    const timer = setInterval(refresh, 45_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      c.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [request]);
  const items = state?.items ?? [];
  const close = () => {
    expand(false);
    button.current?.focus();
  };
  const change = (value: Change) => {
    if (state && !disabled && !busy) void request(value, state.version);
  };
  return (
    <div className="watch19">
      <button
        ref={button}
        type="button"
        className="watch-trigger"
        aria-label="Инициативы агентов"
        aria-expanded={expanded}
        title="Инициативы агентов"
        onClick={() => {
          if (!expanded) void request();
          expand((x) => !x);
        }}
      >
        <WorkspaceIcon name="bell" />
        {items.length > 0 && <span>{items.length}</span>}
      </button>
      {(expanded || items.length > 0) && (
        <section
          className="watch-panel"
          aria-label="Предложения команды"
          onKeyDown={(e) => {
            if (expanded && e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          {expanded && (
            <div className="watch-prefs">
              <div className="watch-row">
                <strong>Инициативы агентов</strong>
                <button type="button" aria-label="Свернуть инициативы" onClick={close}>
                  <WorkspaceIcon name="close" />
                </button>
              </div>
              {state && (
                <>
                  <label>
                    Частота для команды
                    <select
                      aria-label="Частота для команды"
                      value={state.cadence}
                      disabled={disabled || busy}
                      onChange={(e) => change({ cadence: e.target.value as StarsWatchCadence })}
                    >
                      <option value="off">Выключены</option>
                      <option value="quiet">До 1 в день</option>
                      <option value="normal">До 3 в день</option>
                    </select>
                  </label>
                  <p>
                    Только для вас. Stars следит за сроками, остановками и очередью задач. Проверка
                    не расходует токены и не запускает работу.
                  </p>
                  {state.paused ? (
                    <p role="status">
                      {state.paused === "notifications"
                        ? "Уведомления отключены в настройках аккаунта."
                        : "Сейчас действуют тихие часы."}
                    </p>
                  ) : (
                    state.cadence !== "off" &&
                    !items.length && <p role="status">Новых предложений пока нет.</p>
                  )}
                </>
              )}
              {!problem && !state && <p role="status">Загружаем настройки…</p>}
              {problem && <p role="alert">{problem}</p>}
              <button type="button" disabled={busy} onClick={() => void request()}>
                Обновить список
              </button>
            </div>
          )}
          <div aria-live="polite">
            {(expanded ? items : items.slice(0, 1)).map((item) => (
              <article key={item.id}>
                <div className="watch-row">
                  <strong>{name(item.participant_id)}</strong>
                  <small>Только вам</small>
                </div>
                {item.kind === "reminder" && onSchedule ? (
                  <button
                    type="button"
                    className="watch-reminder"
                    onClick={onSchedule}
                    aria-label={"Открыть расписание · " + item.title}
                  >
                    <b>{item.title}</b>
                    <WorkspaceIcon name="arrow" />
                  </button>
                ) : (
                  <b>{item.title}</b>
                )}
                <p>{item.suggestion}</p>
                <div className="watch-actions">
                  <button
                    className="watch-discuss"
                    type="button"
                    disabled={disabled || busy}
                    onClick={() => onDiscuss(item)}
                  >
                    Обсудить
                  </button>
                  {item.project_id && item.work_id && (
                    <a href={workLink(item.project_id, item.work_id)}>К задаче</a>
                  )}
                  <button
                    type="button"
                    disabled={disabled || busy}
                    onClick={() => change({ id: item.id, action: "snooze" })}
                  >
                    Через час
                  </button>
                  <button
                    type="button"
                    disabled={disabled || busy}
                    onClick={() => change({ id: item.id, action: "dismiss" })}
                  >
                    Скрыть
                  </button>
                </div>
              </article>
            ))}
          </div>
          {!expanded && items.length > 1 && (
            <button type="button" onClick={() => expand(true)}>
              Все предложения · {items.length}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
