"use client";
import { OrbitSelect } from "./ui/orbit-select";
import { SettingsCenter } from "./personal-settings/settings-center";
import { AgentRoom } from "./studio-agent";
import { BackToComposer, type ComposerSources } from "./composer-handoff";
import { studioDraftRoom } from "./studio-agent-drafts";
import { COMPOSER_SKILLS } from "./composer-skills";
import { StudioRibbon } from "./studio-ribbon";

import { ResearchWorkspaceContent } from "./research-workspace/workspace-content";
import OrganizationsPage from "./stars/organizations/workspace-content";
import { PresentationsPageContent } from "./presentations/workspace-content";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceIcon as Icon, type IconName } from "./workspace-icons";
import { FeatureLibrary } from "./feature-library";
import styles from "./workspace-sections.module.css";
import { CreativeProjectTool } from "./creative-project-tool";
import { DataWorkbench, StudioDataSurface } from "./studio-data-workbench";
import { MediaWorkbench } from "./media-generation/media-workbench";
import { SitesWorkbench } from "./sites/sites-workbench";
import { GamesWorkbench } from "./games/games-workbench";
import { McpIntegration } from "./mcp-integration";
import { ServiceIntegrations, type ProjectServiceStatus } from "./service-integrations";
import { ADDITIONAL_INTEGRATIONS, lastRead, readTemplate } from "./integration-directory";
import integrationStyles from "./integration-tools.module.css";

import type { GoogleDriveConnectionView } from "@cosmora/contracts";
import type { ChatAttachment } from "@cosmora/contracts/chat-attachments";

export type ToolSurface =
  | "gallery"
  | "documents"
  | "tables"
  | "canvas"
  | "forma"
  | "research"
  | "presentations"
  | "sites"
  | "games"
  | "work"
  | "code"
  | "multi-agent"
  | "skills"
  | "studio"
  | "files"
  | "images"
  | "video"
  | "sound"
  | "music"
  | "apps"
  | "features"
  | "settings";
export const TOOL_ITEMS: { id: ToolSurface; label: string; description: string }[] = [
  { id: "work", label: "Koswork", description: "Проекты и результаты" },
  { id: "code", label: "Koscode", description: "Задачи разработки" },
  { id: "multi-agent", label: "Stars", description: "Команда и роли" },
  { id: "skills", label: "Skills", description: "Навыки и специализации" },
  { id: "files", label: "Анализ файлов", description: "Документы, данные и код" },
  { id: "images", label: "Изображения", description: "Кадр, стиль и композиция" },
  { id: "research", label: "Deep Research", description: "Поиск, источники и отчёты" },
  { id: "presentations", label: "Презентации", description: "Слайды и PPTX" },
  { id: "sites", label: "Сайты", description: "Идея, структура и реализация" },
  { id: "games", label: "Games", description: "Разработка игр" },
  { id: "apps", label: "Интеграции", description: "Внешние сервисы" },
  { id: "features", label: "Возможности", description: "Инструменты и навыки" },
  { id: "settings", label: "Настройки", description: "Ваше пространство" }
];
export const STUDIO_ITEMS = TOOL_ITEMS.filter((item) =>
  COMPOSER_SKILLS.some((skill) => skill.id !== "video" && skill.id === item.id)
);
export type UiPreferences = { compact: boolean; largeText: boolean };
export type WorkspaceProject = {
  id: string;
  title: string;
  status: "DRAFT" | "ACTIVE" | "FAILED" | "ARCHIVED";
  updated_at: string;
  last_message_preview: string | null;
};
type Props = {
  initialTab?: string;
  openSetting?: (tab: string) => void;
  openTables?: () => void;
  tablesFirst?: boolean;
  hasDraft?: boolean;
  onPro: () => void;
  surface: ToolSurface;
  projects: WorkspaceProject[];
  activeProjectId: string | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenProject: (id: string, view?: "chat" | "plan" | "project" | "context") => void;
  onLibraryProjectCreated: (id: string) => void;
  studioDrafts?: Map<string, string>;
  draftChatId?: string | null;
  confidential?: boolean;
  onReturnToComposer?: () => void;
  composerSources?: ComposerSources;
  studioOwnerPending?: boolean;
  onHome?: () => void;
  dataRecoveryOwner?: string | null;
  onDataProjectAvailable: () => void;
  onCompose: (prompt: string, files?: ChatAttachment[]) => void;
  onNavigate: (surface: ToolSurface) => void;
  agentStudioHref: string;
  controlCenterHref: string;
  preferences: UiPreferences;
  onPreferences: (value: UiPreferences) => void;
  preferencesNotice: string;
  runtime: { mode: string; model: string; credential_configured: boolean } | null;
};

function Header({
  icon,
  eyebrow,
  title,
  children,
  action
}: {
  icon: IconName;
  eyebrow: string;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className={styles.hero}>
      <div className={styles.heroTop}>
        <div className={styles.heading}>
          <span className={styles.heroIcon} aria-hidden="true">
            <Icon name={icon} />
          </span>
          <div>
            <p className={styles.eyebrow}>{eyebrow}</p>
            <h2>{title}</h2>
          </div>
        </div>
        {action && <div className={styles.heroAction}>{action}</div>}
      </div>
      <p className={styles.lead}>{children}</p>
    </header>
  );
}
function ActionLink({
  href,
  children,
  primary = false
}: {
  href: string;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <Link className={primary ? styles.primary : styles.secondary} href={href}>
      {children}
      <Icon name="arrow" />
    </Link>
  );
}
function Empty({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <div className={styles.empty}>
      <Icon name={icon} />
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}
function FutureHint({
  children,
  onNavigate
}: {
  children: ReactNode;
  onNavigate: (surface: ToolSurface) => void;
}) {
  return (
    <div className={styles.futureHint}>
      <Icon name="features" />
      <p>{children}</p>
      <button type="button" onClick={() => onNavigate("features")}>
        Что дальше <Icon name="arrow" />
      </button>
    </div>
  );
}
function ResourceCard({
  icon,
  title,
  text,
  href,
  label
}: {
  icon: IconName;
  title: string;
  text: string;
  href: string;
  label: string;
}) {
  return (
    <Link className={styles.resource} href={href}>
      <span className={styles.cardIcon}>
        <Icon name={icon} />
      </span>
      <div className={styles.resourceCopy}>
        <h3>{title}</h3>
        <p>{text}</p>
      </div>
      <span className={styles.cardLink}>
        {label}
        <Icon name="arrow" />
      </span>
    </Link>
  );
}

const STATUS = {
  DRAFT: "Черновик",
  ACTIVE: "В работе",
  FAILED: "Требует внимания",
  ARCHIVED: "Архив"
};
function Work({
  projects,
  loading,
  error,
  onRetry,
  onOpenProject,
  onCompose,
  onNavigate,
  activeProjectId
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [idea, setIdea] = useState("");
  const ideaInput = useRef<HTMLTextAreaElement>(null);
  const items = projects
    .filter(
      (p) =>
        p.title.toLocaleLowerCase("ru").includes(query.toLocaleLowerCase("ru")) &&
        (filter === "all" ||
          (filter === "active" ? p.status !== "ARCHIVED" : p.status === "ARCHIVED"))
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return (
    <>
      <Header
        icon="work"
        eyebrow="Рабочее пространство"
        title="Work"
        action={
          <button
            className={styles.primary}
            onClick={() => onCompose("Хочу создать проект. Цель: \nРезультат: \nСрок: ")}
          >
            Начать с идеи
            <Icon name="arrow" />
          </button>
        }
      >
        Проекты, материалы и следующие шаги — в одном месте.
      </Header>
      <div className={styles.metrics}>
        <div>
          <span>Всего проектов</span>
          <strong>{loading ? "—" : projects.length}</strong>
        </div>
        <div>
          <span>В работе</span>
          <strong>{loading ? "—" : projects.filter((p) => p.status === "ACTIVE").length}</strong>
        </div>
        <div>
          <span>Требуют внимания</span>
          <strong>{loading ? "—" : projects.filter((p) => p.status === "FAILED").length}</strong>
        </div>
      </div>
      <div className={styles.sectionHeading}>
        <h3>Ваши проекты</h3>
        <span>Сначала последние изменения</span>
      </div>
      <div className={styles.toolbar}>
        <label className={styles.search}>
          <Icon name="search" />
          <input
            aria-label="Поиск проектов"
            placeholder="Найти проект…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className={styles.segments} aria-label="Фильтр проектов">
          {[
            ["all", "Все"],
            ["active", "Текущие"],
            ["archive", "Архив"]
          ].map(([id, label]) => (
            <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id ?? "all")}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {loading ? (
        <div className={styles.empty} role="status">
          Загружаем проекты…
        </div>
      ) : error && projects.length === 0 ? (
        <div className={styles.empty}>
          <h3>Не удалось загрузить проекты</h3>
          <p>{error}</p>
          <button className={styles.secondary} onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : items.length ? (
        <div className={styles.projectList}>
          {items.map((p) => (
            <article className={styles.project} key={p.id}>
              <span className={styles.projectIcon}>
                <Icon name="projects" />
              </span>
              <div className={styles.projectCopy}>
                <button className={styles.projectTitle} onClick={() => onOpenProject(p.id)}>
                  {p.title}
                </button>
                <p>{p.last_message_preview || "Добавьте цель и первый шаг проекта."}</p>
                <div className={styles.meta}>
                  <span className={p.status === "FAILED" ? styles.warningBadge : styles.badge}>
                    {STATUS[p.status]}
                  </span>
                  {activeProjectId === p.id && <span>Открыт сейчас</span>}
                  <time dateTime={p.updated_at}>
                    {new Date(p.updated_at).toLocaleDateString("ru", {
                      day: "numeric",
                      month: "short"
                    })}
                  </time>
                </div>
              </div>
              <div className={styles.projectActions}>
                <button onClick={() => onOpenProject(p.id, "plan")}>План</button>
                <button onClick={() => onOpenProject(p.id, "context")}>Контекст</button>
              </div>
            </article>
          ))}
        </div>
      ) : projects.length ? (
        <Empty icon="projects" title="Ничего не найдено">
          Попробуйте другое название или фильтр.
        </Empty>
      ) : (
        <form
          className={styles.workStart}
          onSubmit={(event) => {
            event.preventDefault();
            if (!idea.trim()) return;
            onCompose(
              `Помоги подготовить проект.\n\n${idea.trim()}\n\nСначала уточни недостающие детали и предложи план и следующие шаги.`
            );
          }}
        >
          <span className={styles.workStartIcon} aria-hidden="true">
            <Icon name="projects" />
          </span>
          <div className={styles.workStartCopy}>
            <h3>Здесь начнётся ваш первый проект</h3>
            <p>Начните с цели. Материалы, решения и ход работы будут собраны вокруг задачи.</p>
          </div>
          <label className={styles.workIdea}>
            Цель первого проекта
            <textarea
              ref={ideaInput}
              value={idea}
              onChange={(event) => setIdea(event.target.value)}
              maxLength={4000}
              rows={3}
              placeholder="Что хотите получить? Опишите задачу в нескольких предложениях…"
            />
          </label>
          <div className={styles.workIdeaActions}>
            <button
              type="button"
              className={styles.textButton}
              disabled={Boolean(idea.trim())}
              onClick={() => {
                setIdea("Цель: подготовить план проекта.\nРезультат: \nСрок и ограничения: ");
                ideaInput.current?.focus();
              }}
            >
              Подставить пример
            </button>
            <button type="submit" className={styles.primary} disabled={!idea.trim()}>
              Обсудить проект
              <Icon name="arrow" />
            </button>
          </div>
          <div className={styles.workStartTools}>
            <button type="button" onClick={() => onNavigate("files")}>
              <Icon name="files" />
              Разобрать документ
              <Icon name="arrow" />
            </button>
            <button type="button" onClick={() => onNavigate("code")}>
              <Icon name="code" />
              Подготовить задачу разработки
              <Icon name="arrow" />
            </button>
          </div>
        </form>
      )}
      <p className={styles.footnote}>
        Откроется черновик чата. Проект создаётся после вашего подтверждения.
      </p>
    </>
  );
}

function Code({ onCompose }: Props) {
  const [task, setTask] = useState("");
  const [kind, setKind] = useState("Новая функция");
  const [criteria, setCriteria] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [draftStorage, setDraftStorage] = useState(true);
  const taskInput = useRef<HTMLTextAreaElement>(null);
  const taskExamples: Record<string, string> = {
    "Новая функция":
      "Добавить поиск по названиям проектов. Поиск должен работать без учёта регистра, а пустой запрос — показывать все проекты.",
    Исправление:
      "Найти и исправить причину ошибки при сохранении формы. Проверить обязательные поля, обработку ответа сервера и сообщение об ошибке.",
    "Разбор кода":
      "Разобрать структуру проекта: найти основные модули, объяснить связи между ними и предложить улучшения без изменения файлов."
  };
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("cosmora:code-brief");
      if (raw && raw.length <= 16000) {
        const saved: unknown = JSON.parse(raw);
        if (saved && typeof saved === "object") {
          const data = saved as Record<string, unknown>;
          if (typeof data.task === "string" && data.task.length <= 8000) setTask(data.task);
          if (typeof data.criteria === "string" && data.criteria.length <= 3000)
            setCriteria(data.criteria);
          if (
            typeof data.kind === "string" &&
            ["Новая функция", "Исправление", "Разбор кода"].includes(data.kind)
          )
            setKind(data.kind);
        }
      }
    } catch {
      /* A damaged draft must not prevent composing a new brief. */
    }
    setDraftReady(true);
  }, []);
  useEffect(() => {
    if (!draftReady) return;
    try {
      window.sessionStorage.setItem("cosmora:code-brief", JSON.stringify({ task, criteria, kind }));
    } catch {
      setDraftStorage(false);
    }
  }, [draftReady, task, criteria, kind]);
  return (
    <>
      <Header icon="code" eyebrow="Рабочее пространство" title="Code">
        От задачи к проверенным изменениям. Начните с того, что нужно сделать.
      </Header>
      <Link href="/code-agent" className={styles.primary}>
        Открыть Code-агента: diff, проверка и draft PR
      </Link>
      <div className={styles.split}>
        <form
          className={`${styles.panel} ${styles.codeBrief}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (task.trim())
              onCompose(
                `Задача разработки: ${kind}\n\n${task.trim()}${criteria.trim() ? `\n\nКритерии готовности:\n${criteria.trim()}` : ""}\n\nСначала предложи план и необходимые проверки.`
              );
          }}
        >
          <div className={styles.panelHeading}>
            <h3>Задание для Kosmora</h3>
            <span className={styles.eyebrow}>Черновик</span>
          </div>
          <div className={styles.segments} aria-label="Тип задачи">
            {["Новая функция", "Исправление", "Разбор кода"].map((v) => (
              <button type="button" key={v} aria-pressed={kind === v} onClick={() => setKind(v)}>
                {v}
              </button>
            ))}
          </div>
          <label className={styles.field}>
            Описание задачи
            <textarea
              aria-label="Описание задачи разработки"
              ref={taskInput}
              disabled={!draftReady}
              value={task}
              onChange={(e) => setTask(e.target.value)}
              maxLength={8000}
              placeholder="Например: добавить поиск по проектам с фильтром по статусу…"
              rows={6}
            />
          </label>
          <div className={styles.briefTools}>
            <button
              type="button"
              className={styles.textButton}
              disabled={!draftReady || Boolean(task.trim())}
              onClick={() => {
                setTask(taskExamples[kind] ?? taskExamples["Новая функция"] ?? "");
                taskInput.current?.focus();
              }}
            >
              <Icon name="new-chat" />
              Подставить пример
            </button>
            <span>{task.length.toLocaleString("ru")} / 8 000</span>
          </div>
          <label className={styles.field}>
            <span className={styles.fieldTitle}>
              Критерии готовности <small>Необязательно</small>
            </span>
            <textarea
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
              maxLength={3000}
              placeholder="Ожидаемое поведение, проверки, ограничения…"
              rows={3}
            />
          </label>
          <div className={styles.formFooter}>
            <span>
              {draftStorage
                ? "Откроется черновик чата. Без автоматической отправки."
                : "Сохранение недоступно. Откроется новый чат."}
            </span>
            <button className={styles.primary} disabled={!task.trim()}>
              Обсудить с Kosmora
              <Icon name="arrow" />
            </button>
          </div>
        </form>
        <aside className={`${styles.aside} ${styles.codeAside}`}>
          <div className={styles.panel}>
            <h3>Как строится работа</h3>
            <ol className={styles.steps}>
              <li>
                <strong>Задача</strong>
                <span>Цель и критерии результата</span>
              </li>
              <li>
                <strong>План</strong>
                <span>Изменения и способы проверки</span>
              </li>
              <li>
                <strong>Результат</strong>
                <span>Файлы и обзор выполненного</span>
              </li>
            </ol>
          </div>
          <div className={styles.note}>
            <Icon name="code" />
            <strong>Файлы и изменения в GitHub</strong>
            <p>
              Файлы разрешённого репозитория и просмотр diff. Создание ветки и черновика PR — после
              вашего подтверждения.
            </p>
            <ActionLink href="/github">Открыть GitHub</ActionLink>
          </div>
        </aside>
      </div>
    </>
  );
}

/** The Studio overview page was removed per the stage-three instruction.
 * Old `?surface=studio` links now open the first real tool instead of a card
 * catalog; no overview grid is rendered. */
function StudioRedirect({ onNavigate }: Props) {
  useEffect(() => {
    onNavigate("files");
  }, [onNavigate]);
  return (
    <Header icon="studio" eyebrow="Файлы и медиа" title="Kosmora Studio">
      Открываю рабочие инструменты…
    </Header>
  );
}

function Skills({ agentStudioHref, controlCenterHref }: Props) {
  return (
    <>
      <Header icon="skills" eyebrow="Специализации вашей команды" title="Skills">
        Выбирайте навыки для задачи и проверяйте, какие действия они запрашивают.
      </Header>
      <div className={styles.resourceList}>
        <ResourceCard
          icon="skills"
          title="Каталог Skills"
          text="Просмотр описаний, манифестов и запрашиваемых разрешений."
          href="/skills"
          label="Смотреть каталог"
        />
        <ResourceCard
          icon="multi-agent"
          title="Навыки команды"
          text="Свяжите функции, поведение и роли в конфигурации агента."
          href={agentStudioHref}
          label="Открыть Agent Studio"
        />
        <ResourceCard
          icon="shield"
          title="Контроль доступа"
          text="Проверьте полномочия и ожидающие решения проекта."
          href={controlCenterHref}
          label="Проверить разрешения"
        />
      </div>
      <div className={styles.note}>
        <Icon name="skills" />
        <strong>Каталог работает в режиме предпросмотра</strong>
        <p>
          Установка и выполнение сторонних навыков, публикация и обмен пользовательскими профилями
          пока недоступны.
        </p>
      </div>
    </>
  );
}

type ConnectorState = {
  id: string;
  app: string;
  state: string;
  transport_wired: boolean;
  operations: number;
};
function Apps({ onNavigate, activeProjectId, projects, onCompose }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [view, setView] = useState("catalog");
  const [preferredService, setPreferredService] = useState("");
  const [serviceVisit, setServiceVisit] = useState(0);
  const show = (next: string) => {
    setView(next);
    const url = new URL(window.location.href);
    if (next === "catalog") url.searchParams.delete("integration_view");
    else url.searchParams.set("integration_view", next);
    history.replaceState(history.state, "", url);
  };
  useEffect(() => {
    const requested = new URLSearchParams(location.search).get("integration_view");
    if (requested === "services" || requested === "mcp") setView(requested);
  }, []);
  const [mcpProject, setMcpProject] = useState("");
  useEffect(() => {
    const project = new URLSearchParams(window.location.hash.slice(1)).get("integration_project");
    if (project && projects.some((item) => item.id === project)) {
      setMcpProject(project);
      setView("services");
    }
  }, [projects]);
  const selectedMcpProject =
    projects.find(({ id }) => id === (mcpProject || activeProjectId)) ?? projects[0];
  const [projectServices, setProjectServices] = useState<ProjectServiceStatus | null>(null);
  const [connectors, setConnectors] = useState<ConnectorState[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/integrations/status", {
      cache: "no-store",
      signal: controller.signal
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { connectors?: ConnectorState[] } | null) => {
        if (Array.isArray(data?.connectors)) setConnectors(data.connectors);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  const [driveStatus, setDriveStatus] = useState<GoogleDriveConnectionView["state"] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/storage/drive", {
      cache: "no-store",
      signal: controller.signal
    })
      .then((response) =>
        response.ok ? (response.json() as Promise<GoogleDriveConnectionView>) : null
      )
      .then((view) => {
        if (!controller.signal.aborted) setDriveStatus(view?.state ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  // `implemented` reflects code already shipped, not a hardcoded preview flag.
  // Google Drive really works through personal-settings, GitHub through /github;
  // Telegram personal chats are separate from Bot API identity verification.
  const applications = [
    {
      id: "github",
      name: "GitHub",
      icon: "code",
      category: "Разработка",
      text: "Чтение и редактирование файлов, проверка изменений и создание черновика PR.",
      implemented: true,
      href: "/github",
      action: "Открыть GitHub"
    },
    {
      id: "gitlab",
      name: "GitLab",
      icon: "code",
      category: "Разработка",
      text: "Шаблон для одного проекта GitLab.com. Ветки, коммиты, задачи, запросы на слияние и сборки.",
      implemented: true,
      href: selectedMcpProject
        ? "/custom-integrations/" + encodeURIComponent(selectedMcpProject.id) + "?preset=gitlab"
        : "/?surface=work",
      action: selectedMcpProject ? "Настроить GitLab" : "Выбрать проект"
    },
    {
      id: "graph",
      name: "Граф знаний",
      icon: "multi-agent",
      category: "Знания",
      text: "Узлы, связи, источники и история графа вашего проекта.",
      implemented: true,
      href: `/graph-workspace${activeProjectId ? `?projectId=${encodeURIComponent(activeProjectId)}` : ""}`,
      action: "Открыть граф"
    },
    {
      id: "google-drive",
      name: "Google Drive",
      icon: "projects",
      category: "Материалы",
      text: "Проверяемые копии чатов и результатов. Восстановленный текстовый файл можно выбрать в Work.",
      implemented: true,
      href: "/personal-settings#drive-storage",
      action: "Настроить Drive"
    },
    {
      id: "office",
      name: "Office",
      icon: "files",
      category: "Документы",
      text: "DOCX, XLSX и PPTX через локальное рабочее пространство с проверкой байтов.",
      implemented: true,
      href: "/?surface=files",
      action: "Открыть файлы"
    },
    {
      id: "telegram",
      name: "Telegram",
      icon: "chats",
      category: "Общение",
      text: "Материалы из чатов и уведомления проекта.",
      implemented: false,
      href: "",
      action: ""
    },
    ...ADDITIONAL_INTEGRATIONS
  ];
  // A catalog card only advertises a possible connection. Keep four explicit
  // states so a planned or limited adapter is never mistaken for a working one.
  const availabilityOf = (id: string): "connected" | "configurable" | "limited" | "unsupported" => {
    if (id === "gitlab") return selectedMcpProject ? "configurable" : "limited";
    if (!applications.some((app) => app.id === id && app.implemented)) return "unsupported";
    if (id === "google-drive") {
      if (driveStatus === "connected") return "connected";
      if (driveStatus === "preparing") return "limited";
      if (driveStatus !== "disconnected") return "limited";
      return "configurable";
    }
    if (ADDITIONAL_INTEGRATIONS.some((item) => item.id === id && item.implemented)) {
      if (!selectedMcpProject || projectServices?.project !== selectedMcpProject.id)
        return "limited";
      const status = projectServices?.value;
      const service = status?.services.find((entry) => entry.id === id);
      if (!status || !service || service.account?.state === "refreshing") return "limited";
      if (status?.stopped || service?.account?.state === "reauth_required") return "limited";
      if (service?.configured) return "connected";
      return "configurable";
    }
    const connector = connectors?.find((item) => item.id === id);
    if (connector?.state === "connected") return "connected";
    if (connector?.transport_wired) return "limited";
    return "configurable";
  };
  const availabilityLabel: Record<ReturnType<typeof availabilityOf>, string> = {
    connected: "Подключено",
    configurable: "Настроить",
    limited: "Ограничено",
    unsupported: "В планах"
  };
  const statusOf = (id: string): string => {
    if (id === "gitlab") return selectedMcpProject ? "Шаблон API" : "Выберите проект";
    if (id === "google-drive") {
      if (driveStatus === "connected") return "Подключён";
      if (driveStatus === "disconnected") return "Ожидает подключения владельца";
      if (driveStatus === "preparing") return "Подготавливается папка Drive";
      if (driveStatus === "unavailable") return "Подключение Drive недоступно";
      return "Статус подключения недоступен";
    }

    if (ADDITIONAL_INTEGRATIONS.some((item) => item.id === id && item.implemented)) {
      if (!selectedMcpProject) return "Выберите проект для проверки доступа";
      if (projectServices?.project !== selectedMcpProject.id) return "Проверяем доступ проекта";
      const status = projectServices.value;
      const service = status?.services.find((entry) => entry.id === id);
      if (!status || !service) return "Не удалось проверить доступ";
      if (status.stopped) return "Действия остановлены для проекта";
      if (service.account?.state === "reauth_required") return "Доступ истёк или отозван";
      if (service.account?.state === "refreshing") return "Обновляется доступ";
      if (service.configured) return "Подключён";
      if (readTemplate(id)?.server) return "Нужен серверный доступ";
      return service.account?.oauth_available ? "Отключён" : "OAuth требует настройки";
    }
    const connector = connectors?.find((item) => item.id === id);
    if (!connector) return "Статус подключения недоступен";
    return connector.state === "connected"
      ? "Подключено"
      : connector.transport_wired
        ? "Транспорт подключён"
        : "Ожидает подключения владельца";
  };
  const items = applications.filter(
    (app) =>
      (filter === "all" ||
        (filter === "ready" && app.implemented) ||
        availabilityOf(app.id) === filter) &&
      [app.name, app.category, app.text]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase().trim())
  );
  return (
    <div className="hub21">
      <h2>Интеграции</h2>
      {selectedMcpProject && (
        <Link
          className={integrationStyles.addService}
          href={"/custom-integrations/" + encodeURIComponent(selectedMcpProject.id)}
        >
          ＋ Подключить свой сервис
        </Link>
      )}
      <div className="scope-tools">
        <div className="scope-tabs">
          {[
            ["catalog", "Каталог"],
            ["services", "Доступ"],
            ["mcp", "MCP"]
          ].map(([id, title]) => (
            <button key={id} aria-pressed={view === id} onClick={() => show(id!)}>
              {title}
            </button>
          ))}
        </div>
        {selectedMcpProject && (
          <OrbitSelect
            aria-label="Проект для интеграций"
            value={selectedMcpProject.id}
            onChange={(e) => {
              setProjectServices(null);
              setMcpProject(e.target.value);
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </OrbitSelect>
        )}
      </div>
      {view === "catalog" && (
        <>
          <label className="hub-search">
            <Icon name="search" />
            <input
              aria-label="Поиск приложений"
              placeholder="Поиск приложений и действий"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="hub-filter">
            {[
              ["all", "Все"],
              ["ready", "Доступные"],
              ["connected", "Подключённые"],
              ["limited", "Ограниченные"],
              ["unsupported", "В планах"]
            ].map(([id, label]) => (
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id!)}>
                {label}
              </button>
            ))}
          </div>
          <div className="hub-grid">
            {items.map((app) => (
              <article key={app.id} data-availability={availabilityOf(app.id)}>
                <div>
                  <span className="hub-glyph">
                    <Icon name={app.icon as IconName} />
                  </span>
                  <strong role="heading" aria-level={3}>
                    {app.name}
                  </strong>
                </div>
                <p>{app.text}</p>
                {readTemplate(app.id) && <small>Шаблон · Только чтение</small>}
                {readTemplate(app.id) && availabilityOf(app.id) === "connected" && (
                  <small>
                    {lastRead(
                      projectServices?.value?.services.find((s) => s.id === app.id)?.last_success_at
                    )}
                  </small>
                )}
                <footer>
                  <small title={availabilityLabel[availabilityOf(app.id)]}>
                    {app.implemented ? statusOf(app.id) : availabilityLabel[availabilityOf(app.id)]}
                  </small>
                  {app.implemented &&
                    (app.href === "#service-connections" ? (
                      selectedMcpProject ? (
                        <button
                          onClick={() => {
                            setPreferredService(app.id);
                            setServiceVisit((previous) => previous + 1);
                            show("services");
                          }}
                        >
                          Доступ ↗
                        </button>
                      ) : (
                        <Link href="/?surface=work">Выбрать проект</Link>
                      )
                    ) : (
                      <Link href={app.href}>{app.action} ↗</Link>
                    ))}
                </footer>
              </article>
            ))}
          </div>
          {!items.length && <p role="status">Нет совпадений. Попробуйте другой фильтр.</p>}
        </>
      )}
      {!selectedMcpProject && view !== "catalog" && (
        <button onClick={() => onNavigate("work")}>Выберите проект в Work</button>
      )}
      {selectedMcpProject && (
        <div className={integrationStyles.project} hidden={view === "catalog"}>
          <div hidden={view !== "mcp"}>
            <McpIntegration
              key={selectedMcpProject.id}
              project={selectedMcpProject.id}
              onCompose={onCompose}
            />
          </div>
          <div hidden={view !== "services"}>
            <ServiceIntegrations
              key={`services:${selectedMcpProject.id}:${serviceVisit}`}
              preferred={preferredService}
              project={selectedMcpProject.id}
              onCompose={onCompose}
              onStatus={setProjectServices}
            />
          </div>
        </div>
      )}
      {view === "services" && (
        <>
          {" "}
          <div className={styles.note}>
            <Icon name="shield" />
            <strong>GitHub и дополнительные репозитории</strong>
            <p>
              Основной репозиторий доступен в модуле GitHub. Для других репозиториев выберите
              «Подключить свой сервис» и настройте действия для каждого проекта.
            </p>
          </div>
        </>
      )}
      <FutureHint onNavigate={onNavigate}>
        Сервисы с готовым API требуют доступа к вашему аккаунту. Запланированные записи не выполняют
        внешних запросов. Совместимый сервер можно подключить через MCP.
      </FutureHint>
    </div>
  );
}

export function WorkspaceSections(props: Props) {
  // Hydration changes the owner/chat key. Do not mount any keyed editor before
  // it settles, or a remount can clear a file selection, typed text or consent.
  // Sound and music still have direct URLs outside the composer skill menu.
  const openingEditor =
    (props.studioOwnerPending || props.loading) &&
    (props.surface === "sound" ||
      props.surface === "music" ||
      COMPOSER_SKILLS.some((skill) => skill.id === props.surface));
  const roomKey = JSON.stringify([
    props.dataRecoveryOwner ?? null,
    props.activeProjectId ?? null,
    props.draftChatId ?? null,
    props.confidential ?? false,
    props.surface
  ]);
  const persistedRoom = props.confidential
    ? null
    : studioDraftRoom(
        props.dataRecoveryOwner,
        props.activeProjectId,
        props.draftChatId,
        props.surface === "gallery" ? "images" : props.surface
      );
  const sources =
    props.composerSources && !props.confidential ? { composerSources: props.composerSources } : {};
  let content: ReactNode;
  switch (props.surface) {
    case "work":
      content = <Work {...props} />;
      break;
    case "code":
      content = <Code {...props} />;
      break;
    case "multi-agent":
      content = <OrganizationsPage embedded {...(props.onHome ? { onHome: props.onHome } : {})} />;
      break;
    case "skills":
      content = <Skills {...props} />;
      break;
    case "studio":
      content = <StudioRedirect {...props} />;
      break;
    case "gallery":
      content = (
        <MediaWorkbench
          key={roomKey}
          surface="images"
          initialGallery
          draftScope={persistedRoom}
          {...sources}
        />
      );
      break;
    case "documents":
    case "canvas":
    case "forma":
      content = (
        <CreativeProjectTool
          key={roomKey}
          tool={props.surface}
          {...sources}
          projects={props.projects}
          activeProjectId={props.activeProjectId}
          onCompose={props.onCompose}
          onProjectsChanged={props.onDataProjectAvailable}
        />
      );
      break;
    case "tables":
      content = (
        <DataWorkbench
          {...sources}
          key={roomKey}
          projectId={props.activeProjectId}
          recoveryOwner={props.dataRecoveryOwner ?? null}
          onCompose={props.onCompose}
          onProjectAvailable={props.onDataProjectAvailable}
        />
      );
      break;
    case "files":
      // Resolve the URL's project before accepting local input. Otherwise a late
      // project response remounts this scope and discards the selected file/tab.
      content = (
        <StudioDataSurface
          {...sources}
          initialData={!!props.tablesFirst}
          key={roomKey}
          projectId={props.activeProjectId}
          recoveryOwner={props.dataRecoveryOwner ?? null}
          onCompose={props.onCompose}
          onProjectCreated={props.onLibraryProjectCreated}
          onProjectAvailable={props.onDataProjectAvailable}
        />
      );
      break;
    case "research":
      content = (
        <ResearchWorkspaceContent key={roomKey} embedded initialProjectId={props.activeProjectId} />
      );
      break;
    case "presentations":
      content = <PresentationsPageContent embedded />;
      break;
    case "sites":
      content = (
        <SitesWorkbench
          onProjectsChanged={props.onDataProjectAvailable}
          projects={props.projects}
          initialProjectId={props.activeProjectId}
        />
      );
      break;
    case "games":
      content = (
        <GamesWorkbench
          onProjectsChanged={props.onDataProjectAvailable}
          projects={props.projects}
          initialProjectId={props.activeProjectId}
        />
      );
      break;
    case "apps":
      content = <Apps {...props} />;
      break;
    case "features":
      content = (
        <FeatureLibrary
          key={props.dataRecoveryOwner ?? "anonymous"}
          owner={props.dataRecoveryOwner ?? null}
          busy={!!props.hasDraft}
          compose={props.onCompose}
          launch={(target, tab) => {
            if (tab && props.openSetting) props.openSetting(tab);
            else if (target === "tables") {
              if (props.openTables) props.openTables();
              else props.onNavigate("files");
            } else props.onNavigate(target);
          }}
        />
      );
      break;
    case "settings":
      content = <SettingsCenter {...props} apps={<Apps {...props} />} />;
      break;
    default:
      content = (
        <MediaWorkbench
          key={roomKey}
          surface={props.surface}
          draftScope={persistedRoom}
          {...sources}
        />
      );
  }
  return (
    <section
      data-studio={STUDIO_ITEMS.some((i) => i.id === props.surface) ? props.surface : undefined}
      className={`capability-workspace ${styles.root}`}
      aria-label={
        TOOL_ITEMS.find((item) => item.id === props.surface)?.label ??
        COMPOSER_SKILLS.find((item) => item.id === props.surface)?.label
      }
    >
      {props.onReturnToComposer && <BackToComposer onReturn={props.onReturnToComposer} />}
      {props.onReturnToComposer &&
        !openingEditor &&
        !props.confidential &&
        !props.dataRecoveryOwner && (
          <p role="status">
            Перенос из чата недоступен без подтверждённого профиля. Вернитесь в чат, чтобы сохранить
            черновик перед обновлением страницы.
          </p>
        )}
      <StudioRibbon active={props.surface} go={props.onNavigate} />
      {openingEditor ? (
        <p role="status">Открываю рабочую область…</p>
      ) : props.surface === "sites" ||
        props.surface === "games" ||
        props.surface === "presentations" ||
        props.surface === "research" ? (
        <AgentRoom
          key={roomKey}
          mode={props.surface}
          {...sources}
          {...(!props.confidential
            ? {
                ...(props.studioDrafts ? { drafts: props.studioDrafts } : {}),
                roomKey: persistedRoom ?? roomKey
              }
            : {})}
        >
          {content}
        </AgentRoom>
      ) : (
        content
      )}
    </section>
  );
}
