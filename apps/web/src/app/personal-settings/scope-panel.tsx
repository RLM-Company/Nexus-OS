"use client";
import { useEffect, useState } from "react";
import { OrbitSelect } from "../ui/orbit-select";
import { ContextMemorySettings } from "../context-memory-settings";
import { ChatSkillSettings, PersonalSkillSettings } from "../chat-skill-settings";
type Item = { id: string; title: string; status?: string };
export function ScopePanel({ skills }: { skills: boolean }) {
  const [kind, setKind] = useState<"chat" | "project">("chat"),
    [selected, pick] = useState("");
  const [items, load] = useState<Item[] | null>(null),
    [failed, fail] = useState(false),
    [retry, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    load(null);
    fail(false);
    void fetch("/api/v1/" + kind + "s", { cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = (await r.json()) as { items: Item[] };
        if (!controller.signal.aborted)
          load(data.items.filter((i) => kind === "chat" || i.status === "ACTIVE"));
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [kind, retry]);
  const target = items?.find((i) => i.id === selected) ?? items?.[0];
  return (
    <div className="scope-panel">
      <div className="scope-tools">
        <div className="scope-tabs">
          {(["chat", "project"] as const).map((k) => (
            <button
              key={k}
              aria-pressed={kind === k}
              onClick={() => {
                if (kind !== k) {
                  load(null);
                  pick("");
                  setKind(k);
                }
              }}
            >
              {k === "chat" ? "Чат" : "Проект"}
            </button>
          ))}
        </div>
        {target && (
          <OrbitSelect
            aria-label={kind === "chat" ? "Выберите чат" : "Выберите проект"}
            value={target.id}
            onChange={(e) => pick(e.target.value)}
          >
            {items?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.title || "Без названия"}
              </option>
            ))}
          </OrbitSelect>
        )}
      </div>
      {failed ? (
        <button onClick={() => reload(retry + 1)}>Не удалось загрузить список. Повторить</button>
      ) : !items ? (
        <p>Загрузка…</p>
      ) : !target ? (
        <p>{kind === "chat" ? "Создайте первый чат." : "Нет активных проектов."}</p>
      ) : skills ? (
        kind === "chat" ? (
          <ChatSkillSettings chatId={target.id} disabled={false} />
        ) : (
          <PersonalSkillSettings
            key={target.id}
            path={"/api/v1/projects/" + encodeURIComponent(target.id) + "/work-skills"}
            disabled={false}
            label="Навыки проекта"
            description="Выберите до трёх инструкций для новых задач Work. Уже принятые задачи сохранят исходные инструкции."
            emptyMessage="Создайте личный навык для проекта."
          />
        )
      ) : (
        <ContextMemorySettings target={{ kind, id: target.id }} />
      )}
    </div>
  );
}
