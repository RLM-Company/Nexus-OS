"use client";
import { useEffect, useSyncExternalStore } from "react";
const key = "kosmora.appearance.v1";
export const clouds = [
  ["violet", "Космора", "Фиолетовый"],
  ["sky", "Вега", "Синий"],
  ["rose", "Лира", "Розовый"],
  ["ruby", "Антарес", "Красный"],
  ["mint", "Мира", "Мятный"],
  ["amber", "Сол", "Янтарный"]
] as const;
export const solar = [
  ["sun", "Солнце", "Золотой"],
  ["mercury", "Меркурий", "Бронзовый"],
  ["venus", "Венера", "Медовый"],
  ["earth", "Земля", "Лазурный"],
  ["moon", "Луна", "Серебряный"],
  ["mars", "Марс", "Терракота"],
  ["jupiter", "Юпитер", "Коралловый"],
  ["saturn", "Сатурн", "Песочный"],
  ["uranus", "Уран", "Бирюзовый"],
  ["neptune", "Нептун", "Кобальт"],
  ["pluto", "Плутон", "Пудровый"]
] as const;
export const cosmic = [
  ["nova", "Нова", "Солнечный"],
  ["orbi", "Орби", "Ультрамарин"],
  ["nebula", "Небула", "Сиреневый"],
  ["pulsar", "Пульсар", "Индиго"],
  ["eclipse", "Эклипс", "Лунный"],
  ["comet", "Комета", "Аквамарин"],
  ["atlas", "Атлас", "Изумрудный"],
  ["quasar", "Квазар", "Малиновый"]
] as const;
export const companions = [...clouds, ...solar, ...cosmic];
const defaults = { plan: "base", friend: "violet", still: false, glow: true };
type Appearance = typeof defaults;
let current = defaults;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useAppearance() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => defaults
  );
}
function apply(value: Appearance) {
  current = value;
  const d = document.documentElement.dataset;
  d.aurora = value.glow && value.plan === "pro" ? "pro" : "white";
  d.friend = value.friend;
  d.still = String(value.still);
  listeners.forEach((fn) => fn());
}
export function change(part: Partial<Appearance>) {
  apply({ ...current, ...part });
  try {
    localStorage.setItem(key, JSON.stringify(current));
  } catch {
    /* session only */
  }
}
export function AppearanceSync() {
  useEffect(() => {
    function read() {
      try {
        const v = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Appearance> | null;
        apply({
          plan:
            typeof v?.plan === "string" && ["base", "plus", "pro"].includes(v?.plan)
              ? v.plan
              : "base",
          friend:
            typeof v?.friend === "string" && companions.some(([id]) => id === v.friend)
              ? v.friend
              : "violet",
          glow: v?.glow !== false,
          still: v?.still === true
        });
      } catch {
        apply(defaults);
      }
    }
    read();
    if (location.hash === "#aurora") {
      history.replaceState(history.state, "", location.pathname + location.search);
      document.documentElement.dataset.arrival = "true";
      window.setTimeout(() => delete document.documentElement.dataset.arrival, 3200);
    }
    const sync = (e: StorageEvent) => {
      if (!e.key || e.key === key) read();
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  return null;
}
