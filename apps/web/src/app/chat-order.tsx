"use client";
import { useEffect, useRef, useState } from "react";
import { useOrbitDetails } from "./ui/orbit-motion";
import { WorkspaceIcon } from "./workspace-icons";
const key = "kosmora.chat-order.v1";
const options = {
  activity: "По активности",
  newest: "Сначала новые",
  oldest: "Сначала старые",
  title: "По названию"
};
type Order = keyof typeof options;
const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
export function orderChats<T extends { title: string; created_at: string; updated_at: string }>(
  chats: T[],
  order: Order
) {
  return [...chats].sort((a, b) => {
    if (order === "title") return collator.compare(a.title, b.title);
    if (order === "activity") return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    return (order === "oldest" ? 1 : -1) * (Date.parse(a.created_at) - Date.parse(b.created_at));
  });
}
export function useChatOrder() {
  const [order, setOrder] = useState<Order>("activity");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved && Object.hasOwn(options, saved)) setOrder(saved as Order);
    } catch {
      /* session only */
    }
  }, []);
  return {
    order,
    choose(value: Order) {
      setOrder(value);
      try {
        localStorage.setItem(key, value);
      } catch {
        /* session only */
      }
    }
  };
}
export function ChatOrder({ order, choose }: { order: Order; choose: (value: Order) => void }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const close = useOrbitDetails(ref);
  return (
    <details className="rail-layout" ref={ref}>
      <summary aria-label="Сортировка чатов" title={"Сортировка чатов · " + options[order]}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3 5.5h18M6.5 12h11M10 18.5h4" />
        </svg>
      </summary>
      <div className="rail-options" role="group" aria-label="Порядок чатов">
        <small>Порядок чатов</small>
        {(Object.keys(options) as Order[]).map((value) => (
          <button
            type="button"
            key={value}
            aria-pressed={order === value}
            title={value === "activity" ? "По времени последнего изменения" : undefined}
            onClick={() => {
              choose(value);
              close();
              ref.current?.querySelector("summary")?.focus();
            }}
          >
            {options[value]}
            {value === order && <WorkspaceIcon name="check" />}
          </button>
        ))}
      </div>
    </details>
  );
}
