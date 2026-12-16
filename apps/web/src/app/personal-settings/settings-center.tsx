"use client";
import { ScopePanel } from "./scope-panel";
import { useEffect, useState } from "react";
import Link from "next/link";
import { WorkspaceIcon as Icon } from "../workspace-icons";
import { Companion } from "../companion";
import { ThemePicker } from "../adaptive-ui/theme-picker";
import { DesktopWidgets } from "../adaptive-ui/desktop";
import { GlowSwitch, DemoPlans, PetSettings } from "../aurora";
import { AccountFields } from "./account-fields";
import { FinancePanel } from "./finance-panel";
import { InterfaceSettings } from "./interface-settings";
import { AdaptiveSettingsPanel } from "../adaptive-ui/settings";
import { ScheduledDispatches } from "./scheduled-dispatches";
import { AutomationSettings } from "./automation-settings";
import { LocalVaultSettings } from "./local-vault-settings";
import { GoogleDriveSettings } from "./google-drive-settings";
import PrivacyPanel from "./privacy-panel";
import styles from "../workspace-sections.module.css";
import { categories, resolveTab, matching } from "./sections";
type OwnerSessionView = {
  status: "active" | "revoked" | "expired";
  assurance: "local" | "single_factor" | "multi_factor";
  actor_kind: "owner" | "system" | "agent";
  expires_at: string;
  last_seen_at: string;
  current: boolean;
};
type OwnerSessionState =
  | { phase: "loading" }
  | { phase: "unavailable" }
  | { phase: "ready"; current: OwnerSessionView | null; activeCount: number };

const isOwnerSessionView = (value: unknown): value is OwnerSessionView => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<OwnerSessionView>;
  return (
    (candidate.status === "active" ||
      candidate.status === "revoked" ||
      candidate.status === "expired") &&
    (candidate.assurance === "local" ||
      candidate.assurance === "single_factor" ||
      candidate.assurance === "multi_factor") &&
    (candidate.actor_kind === "owner" ||
      candidate.actor_kind === "system" ||
      candidate.actor_kind === "agent") &&
    typeof candidate.expires_at === "string" &&
    typeof candidate.last_seen_at === "string" &&
    typeof candidate.current === "boolean"
  );
};

const assuranceLabel = (assurance: OwnerSessionView["assurance"]): string => {
  if (assurance === "multi_factor") return "Многофакторная проверка";
  if (assurance === "single_factor") return "Подтверждённая сессия";
  return "Локальная проверка";
};

const formatSessionDate = (value: string): string => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "время не подтверждено";
  return parsed.toLocaleString("ru", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
};

const sessionNeedsRotation = (session: OwnerSessionView): boolean => {
  const expiresAt = new Date(session.expires_at).getTime();
  if (!Number.isFinite(expiresAt)) return false;
  return session.status !== "active" || expiresAt - Date.now() <= 48 * 60 * 60 * 1000;
};

export function SettingsCenter({
  initialTab,
  apps,
  standalone,
  onPreferences,
  onPro,
  controlCenterHref = "/control-center",
  agentStudioHref = "/agent-studio",
  runtime
}: {
  initialTab?: string;
  apps?: React.ReactNode;
  standalone?: boolean;
  onPreferences?: (p: { compact: boolean; largeText: boolean }) => void;
  onPro: () => void;
  controlCenterHref?: string;
  agentStudioHref?: string;
  runtime?: { mode: string; model: string; credential_configured: boolean } | null;
}) {
  const [tab, setTab] = useState(resolveTab(initialTab));
  const [query, search] = useState("");
  const [expanded, expand] = useState(false);
  const current = categories.find((c) => c[0] === tab) ?? categories[0];
  const results = matching(query);
  useEffect(() => {
    const sync = () =>
      setTab(
        resolveTab(
          standalone
            ? /(?:^#|&)(?:drive_state|drive_code|drive_error|drive_result)=/.test(location.hash)
              ? "drive-storage"
              : location.hash.slice(1) || initialTab
            : initialTab === "general"
              ? new URLSearchParams(location.search).get("tab") || initialTab
              : initialTab
        )
      );
    sync();
    if (standalone) {
      window.addEventListener("hashchange", sync);
      return () => window.removeEventListener("hashchange", sync);
    }
  }, [standalone, initialTab]);
  function go(id: string) {
    setTab(resolveTab(id));
    search("");
    expand(false);
    if (standalone) location.hash = id;
    requestAnimationFrame(() =>
      document.querySelector(".pref-body>h2")?.scrollIntoView({ block: "nearest" })
    );
  }
  const [ownerSessionState, setOwnerSessionState] = useState<OwnerSessionState>({
    phase: "loading"
  });

  useEffect(() => {
    let active = true;
    const loadOwnerSession = async (): Promise<void> => {
      try {
        const response = await fetch("/api/v1/identity/sessions", { cache: "no-store" });
        if (!response.ok) throw new Error("owner-session-unavailable");
        const payload = (await response.json()) as { items?: unknown };
        if (!Array.isArray(payload.items)) throw new Error("owner-session-invalid");
        if (!payload.items.every(isOwnerSessionView)) throw new Error("owner-session-invalid");
        const sessions = payload.items;
        const current =
          sessions.find((session) => session.current && session.actor_kind === "owner") ?? null;
        if (active) {
          setOwnerSessionState({
            phase: "ready",
            current,
            activeCount: sessions.filter(
              (session) => session.status === "active" && session.actor_kind === "owner"
            ).length
          });
        }
      } catch {
        if (active) setOwnerSessionState({ phase: "unavailable" });
      }
    };

    void loadOwnerSession();
    return () => {
      active = false;
    };
  }, []);

  const currentOwnerSession =
    ownerSessionState.phase === "ready" ? ownerSessionState.current : null;
  const ownerSessionHealthy = currentOwnerSession?.status === "active";
  const ownerSessionExpiryLabel = currentOwnerSession
    ? formatSessionDate(currentOwnerSession.expires_at)
    : null;

  return (
    <div
      className="pref-center"
      data-area={tab}
      data-menu={expanded}
      data-standalone={!!standalone}
      onKeyDown={(e) => {
        if (e.key === "Escape") expand(false);
      }}
    >
      <aside className="pref-rail">
        <div className="pref-brand">
          {standalone && (
            <Link href="/" aria-label="Вернуться в Kosmora">
              ‹
            </Link>
          )}
          <h1>Настройки</h1>
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {current[1]} <Icon name="panel-open" />
          </button>
        </div>
        <div className="pref-index">
          <label className="pref-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder="Поиск настроек"
              aria-label="Поиск настроек"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && results[0]) go(results[0][0]);
                if (e.key === "Escape") {
                  search("");
                  expand(false);
                }
              }}
            />
          </label>
          <nav aria-label="Категории настроек">
            {results.map(([id, label, icon, , group], index) => (
              <div key={id}>
                {group !== results[index - 1]?.[4] && <small>{group}</small>}
                <button type="button" aria-pressed={tab === id} onClick={() => go(id)}>
                  <Icon name={icon} />
                  {label}
                </button>
              </div>
            ))}
            {!results.length && <p>Нет совпадений</p>}
          </nav>
        </div>
      </aside>
      <div key={tab} className="pref-body">
        <h2>{current[1]}</h2>
        {(tab === "skills" || tab === "memory") && <ScopePanel skills={tab === "skills"} />}
        {tab === "apps" && (apps ?? <Link href="/?surface=apps">Открыть каталог интеграций</Link>)}
        {tab === "general" && (
          <>
            <button className="pref-hero" onClick={() => go("pet")}>
              <span>
                <strong>Ваш помощник</strong>
                <small>Выбрать персонажа и цвет</small>
              </span>
              <span className="pref-orbits">
                <Companion />
              </span>
            </button>
            <ThemePicker />
            <GlowSwitch />
            <InterfaceSettings onUpdate={(p) => onPreferences?.(p)} />
          </>
        )}
        {["profile-settings", "model-settings", "account-usage", "relay-settings"].includes(
          tab
        ) && <AccountFields tab={tab} />}
        {tab === "account-usage" && <FinancePanel />}
        {tab === "scheduled-dispatches" && <ScheduledDispatches />}
        {tab === "automation-settings" && <AutomationSettings />}
        {tab === "drive-storage" && <GoogleDriveSettings />}
        {tab === "account-data" && (
          <>
            <PrivacyPanel />
            <LocalVaultSettings />
          </>
        )}
        {tab === "custom" && (
          <>
            <AdaptiveSettingsPanel />
            <section className="adaptive-desktop custom-desktop">
              <h3>Рабочий стол</h3>
              <DesktopWidgets />
              <Link href="/desktop">Открыть на весь экран</Link>
            </section>
          </>
        )}
        {tab === "plans" && <DemoPlans onPro={onPro} />}
        {tab === "pet" && <PetSettings />}
        {tab === "help" && (
          <div className="orbit-help">
            <h3>Справка Kosmora</h3>
            <details open>
              <summary>Как открыть Koscode?</summary>Нажмите на логотип в боковой панели и выберите
              Koscode. Для обычного чата вернитесь в Kosmora AI.
            </details>
            <details>
              <summary>Как настроить модель?</summary>Нажмите на название модели под сообщением.
              Выберите профиль и передвиньте ползунок усилий. Настройка ускорения находится там же.
            </details>
            <details>
              <summary>Как собрать команду?</summary>Откройте Stars, создайте организацию и дважды
              нажмите на свободное место карты. Участников можно пригласить через меню команды.
            </details>
            <button onClick={() => go("profile-settings")}>Настройки аккаунта</button>
          </div>
        )}
        {tab === "session" && (
          <>
            <div className={styles.profileSummary}>
              <span className={styles.profileAvatar}>
                <Icon name="owner" />
              </span>
              <div>
                <h3>Владелец</h3>
                <p>
                  {ownerSessionState.phase === "loading"
                    ? "Проверяем текущую сессию…"
                    : ownerSessionHealthy
                      ? "Доступ подтверждён сервером"
                      : "Статус сессии требует внимания"}
                </p>
              </div>
              <span className={styles.badge}>
                {ownerSessionState.phase === "loading"
                  ? "Проверка"
                  : ownerSessionHealthy
                    ? "Активна"
                    : "Нет подтверждения"}
              </span>
            </div>
            <h3>Доступ владельца</h3>
            <div className={styles.statusBox} data-testid="owner-session-status">
              <span className={styles.badge}>
                {ownerSessionState.phase === "loading"
                  ? "Проверяем"
                  : ownerSessionHealthy
                    ? "Сессия активна"
                    : "Недоступно"}
              </span>
              <strong>
                {currentOwnerSession
                  ? assuranceLabel(currentOwnerSession.assurance)
                  : ownerSessionState.phase === "loading"
                    ? "Получаем состояние с сервера"
                    : "Текущая сессия не подтверждена"}
              </strong>
            </div>
            {ownerSessionState.phase === "ready" && currentOwnerSession ? (
              <>
                <p>
                  Действует до <strong>{ownerSessionExpiryLabel}</strong>.
                </p>
                <p>Активных сессий владельца: {ownerSessionState.activeCount}.</p>
                {sessionNeedsRotation(currentOwnerSession) && (
                  <p className={styles.notice} role="status">
                    Срок действия текущей сессии близок к завершению или сессия уже неактивна.
                    Обновите доступ до следующего обслуживания.
                  </p>
                )}
              </>
            ) : ownerSessionState.phase === "unavailable" ? (
              <p className={styles.footnote}>
                Сервер не подтвердил состояние текущей сессии. Остальные настройки остаются
                доступны, но перед обслуживанием или запуском проверьте доступ владельца.
              </p>
            ) : null}
          </>
        )}
        {tab === "model-settings" && (
          <>
            <h3>Подключение модели</h3>
            <div className={styles.statusBox}>
              <span className={styles.badge}>
                {!runtime
                  ? "Нет данных"
                  : runtime.mode === "mock"
                    ? "Демонстрационный режим"
                    : runtime.credential_configured
                      ? "Провайдер настроен"
                      : "Требуется настройка"}
              </span>
              <strong>
                {runtime?.mode !== "mock" && runtime
                  ? runtime.model
                  : "Модель для обычного чата и Manager"}
              </strong>
            </div>
            <p>
              Проверьте текущую конфигурацию и доступность модели. Настроенный провайдер ещё не
              означает успешный ответ.
            </p>
            <Link href="/model-status">Открыть диагностику</Link>
          </>
        )}
        {tab === "access" && (
          <>
            <p>
              Уровень автономности и полномочия проверяются для выбранного проекта. Здесь можно
              перейти к его профилю, разрешениям и ожидающим решениям.
            </p>
            <Link href={controlCenterHref}>Центр управления</Link>
            <p className={styles.footnote}>Внешний вид интерфейса не меняет права агентов.</p>
          </>
        )}
        {tab === "team" && (
          <>
            <p>
              Настройте роли и подчинение в Agent Studio. Для общения и работы с картой откройте
              Stars.
            </p>
            <Link href={agentStudioHref}>Agent Studio</Link>
            <Link href="/stars/organizations">Открыть Stars</Link>
          </>
        )}
      </div>
    </div>
  );
}
