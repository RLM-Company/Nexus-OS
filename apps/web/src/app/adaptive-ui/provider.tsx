"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import { usePathname } from "next/navigation";
import {
  defaultAdaptiveProfile,
  parseAdaptiveSettings,
  type AdaptiveProfile,
  type AdaptiveSettings
} from "@cosmora/contracts";

type AdaptiveContextValue = {
  settings: AdaptiveSettings | null;
  ownerScope: string | null;
  profile: AdaptiveProfile;
  error: string | null;
  save: (next: AdaptiveSettings, undo?: boolean) => Promise<AdaptiveSettings>;
  reload: () => Promise<void>;
};
const AdaptiveContext = createContext<AdaptiveContextValue | null>(null);
export function useAdaptiveUI() {
  const value = useContext(AdaptiveContext);
  if (!value) throw Error("AdaptiveUIProvider missing");
  return value;
}
const defaultProfile = defaultAdaptiveProfile();
export function AdaptiveUIProvider({ children }: { children: ReactNode }) {
  const [envelope, setEnvelope] = useState<{ owner: string; settings: AdaptiveSettings } | null>(
    null
  );
  const settings = envelope?.settings ?? null;
  const ownerScope = envelope?.owner ?? null;
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const pathname = usePathname();
  const reload = useCallback(async () => {
    const generation = ++sequence.current;
    try {
      const response = await fetch("/api/v1/adaptive-ui", {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw Error("Настройки интерфейса недоступны.");
      const envelope = (await response.json()) as { owner_scope?: unknown; settings?: unknown };
      const next = parseAdaptiveSettings(envelope.settings);
      if (!next || typeof envelope.owner_scope !== "string")
        throw Error("Некорректная конфигурация интерфейса.");
      if (sequence.current === generation) {
        setEnvelope({ owner: envelope.owner_scope, settings: next });
        setError(null);
      }
    } catch (cause) {
      if (sequence.current === generation) {
        setEnvelope(null);
        setError(cause instanceof Error ? cause.message : "Ошибка загрузки.");
      }
    }
  }, []);
  useEffect(() => {
    // Never use a persisted browser cache shared by different accounts.
    void reload();
    const focus = () => void reload();
    window.addEventListener("focus", focus);
    return () => {
      ++sequence.current;
      window.removeEventListener("focus", focus);
    };
  }, [pathname, reload]);
  const profile = settings?.profiles.find((p) => p.name === settings.active) ?? defaultProfile;
  const previousTheme = useRef<string | null>(null);
  useEffect(() => {
    const root = document.documentElement;
    const animate =
      previousTheme.current !== null &&
      previousTheme.current !== profile.theme &&
      !profile.reducedMotion &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    previousTheme.current = profile.theme;
    if (animate) root.classList.add("orbit-changing");
    const timer = window.setTimeout(() => root.classList.remove("orbit-changing"), 460);

    root.dataset.adaptiveTheme = profile.theme;
    root.dataset.adaptiveAccent = profile.accent;
    root.dataset.adaptiveFont = profile.font;
    root.dataset.adaptiveDensity = profile.density;
    root.dataset.adaptiveRadius = String(profile.radius);
    root.dataset.adaptiveSidebar = profile.sidebar;
    if (profile.reducedMotion) root.dataset.adaptiveMotion = "reduced";
    else delete root.dataset.adaptiveMotion;
    return () => {
      window.clearTimeout(timer);
      root.classList.remove("orbit-changing");
    };
  }, [profile]);
  useEffect(
    () => () => {
      const root = document.documentElement;
      delete root.dataset.adaptiveTheme;
      delete root.dataset.adaptiveAccent;
      delete root.dataset.adaptiveFont;
      delete root.dataset.adaptiveDensity;
      delete root.dataset.adaptiveRadius;
      delete root.dataset.adaptiveSidebar;
      delete root.dataset.adaptiveMotion;
    },
    []
  );
  const save = useCallback(
    async (next: AdaptiveSettings, undo = false) => {
      if (!ownerScope || !parseAdaptiveSettings(next)) throw Error("Некорректная конфигурация.");
      const generation = ++sequence.current;
      const response = await fetch("/api/v1/adaptive-ui" + (undo ? "/undo" : ""), {
        method: undo ? "POST" : "PUT",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ owner_scope: ownerScope, settings: next }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        if (response.status === 409) {
          await reload();
          throw Error("Версия изменилась или нет истории. Проверьте настройки и повторите.");
        }
        throw Error("Сервер не сохранил настройки.");
      }
      const envelope = (await response.json()) as { owner_scope?: unknown; settings?: unknown };
      const saved = parseAdaptiveSettings(envelope.settings);
      if (!saved || envelope.owner_scope !== ownerScope) throw Error("Некорректный ответ сервера.");
      if (sequence.current === generation) {
        setEnvelope({ owner: ownerScope, settings: saved });
        setError(null);
      } else void reload();
      return saved;
    },
    [reload, ownerScope]
  );
  return (
    <AdaptiveContext.Provider value={{ settings, profile, error, save, reload, ownerScope }}>
      {children}
    </AdaptiveContext.Provider>
  );
}
export function withProfile(
  settings: AdaptiveSettings,
  profile: AdaptiveProfile
): AdaptiveSettings {
  return {
    ...settings,
    profiles: settings.profiles.map((p) => (p.name === settings.active ? profile : p)),
    active: profile.name
  };
}
