"use client";
import { Fragment } from "react";
import { useProposalInbox } from "./custom-integrations/[projectId]/proposal-inbox";
import { Pet } from "./pet";
import { Companion } from "./companion";

import Link from "next/link";
import { ChatOrder, orderChats, useChatOrder } from "./chat-order";
import { useOrbitArrival } from "./ui/orbit-motion";
import { OrbitModeSwitch } from "./ui/orbit-mode-switch";
import { KoscodeNavigation } from "./koscode-navigation";
import koscodeStyles from "./koscode-navigation.module.css";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent
} from "react";
import { assessTaskComplexity, chooseGreeting, type TaskComplexity } from "./chat-mode";
import { SidebarResize, useSidebarWidth, useSidebarCollapse } from "./sidebar-resize";
import { usePersonalTools, ToolNotice } from "./personal-tools";
import { ChatTabs } from "./chat-tabs";
import { InstallApp } from "./install-app";
import { AnswerTools, ChatResponse } from "./chat-response";
import chatCodeStyles from "./chat-code.module.css";
import { VoiceComposer } from "./voice/voice-composer";
import { CompactVoicePlayback } from "./voice/voice-playback";
import { VoiceAgenda } from "./voice/voice-agenda-panel";
import { VoiceAssistant } from "./voice/voice-assistant";
import { writeMeetingStarsDraft } from "./voice/meeting-stars-handoff";
import { LoadingDots } from "./ui/feedback";
import { ModelPicker, SystemMessage } from "./ui/kosmora-controls";
import { COMPOSER_SKILLS } from "./composer-skills";
import { CanvasEditor } from "./canvas-editor/canvas-editor";
import canvasChat from "./canvas-editor/canvas-chat.module.css";
import { ChatHistoryActions } from "./chat-history-actions";
import { ChatBranches, ChatBranchButton, ChatForkButton } from "./chat-branches";
import { useChatNavigation, ChatContextPanel, ChatToCanvas } from "./chat-workspace";
import { ChatItemMenu } from "./chat-item-menu";
import { CreateProjectDialog } from "./create-project-dialog";
import { ProfileOnboarding } from "./profile-onboarding";
import { greetingByAssistantGender, type GreetingProfile } from "./profile-onboarding-core";
import { ClarificationCardPanel } from "./clarification-card";
import { ChatTaskPlanPanel } from "./chat-task-plan-panel";
import { useChatTaskPlan } from "./use-chat-task-plan";
import { ChatSearchTrigger } from "./chat-search-trigger";
import { ProjectSpace } from "./project-space";
import { QuickSwitcher } from "./quick-switcher";
import { pinsFirst } from "./pinned-navigation";
import {
  DRAFT_LIMITS,
  browserComposerDraftKey,
  captureComposerDraft,
  clearComposerDraft,
  clearComposerDraftIfUnchanged,
  readComposerDraft
} from "./composer-draft-storage";
import { clearStudioChatDrafts } from "./studio-agent-drafts";
import { restoredRunState, type TerminalRunObservation } from "./restored-run-state";
import { recoverableRunDraft } from "./recoverable-run-draft";
import { createChatStreamReplay } from "./chat-stream-replay";
import { useLiveComposerText } from "./use-live-composer-text";
import {
  chatSendRetryKey,
  chatSendReceiptUrl,
  clearChatSendRetry,
  clearNewChatRetry,
  readChatSendRetry,
  saveChatSendRetry
} from "./chat-send-retry";
import { useBrowserComposerDraft } from "./use-browser-composer-draft";
import {
  desktopDraftBridge,
  nativeDraftScope,
  purgeUnscopedLegacyDrafts
} from "./desktop-draft-bridge";
import { ProjectContextPanel } from "./project-context-panel";
import { ProjectContextPreview } from "./project-context-preview";
import { ManagerWorkPanel } from "./manager-work-panel";
import { MailMeeting } from "./mail-meeting";
import { ChatWorkProgress } from "./chat-work-progress";
import {
  applyLiveDelta,
  markLiveTerminal,
  parseLiveProgress,
  type LiveProgress
} from "./chat-live-state";
import { ChatWorkHandoff } from "./chat-work-handoff";
import { canStartSupplierWork, SupplierWorkHandoff } from "./supplier-work-handoff";
import { purgeLegacySupplierHandoffs } from "./supplier-office-draft";
import { useExecutionGate } from "./use-execution-gate";
import { useLocalVaultContext } from "./use-local-vault";
import { WorkspaceIcon } from "./workspace-icons";
import { AccountMenu, MobileNavigation, WorkspaceModeMenu } from "./workspace-navigation";
import {
  ChatAttachmentPicker,
  ChatMessageAttachments,
  useChatAttachments
} from "./chat-attachments";
import {
  KosmoraComposerActions,
  type KosmoraComposerActionsValue
} from "./kosmora-composer-actions";
import { isValidChatAttachments, type ChatAttachment } from "@cosmora/contracts/chat-attachments";
import {
  WorkspaceSections,
  TOOL_ITEMS,
  type ToolSurface,
  type UiPreferences
} from "./workspace-sections";

type Project = {
  id: string;
  title: string;
  status: "DRAFT" | "ACTIVE" | "FAILED" | "ARCHIVED";
  created_at: string;
  updated_at: string;
};

type ProjectSummary = Project & {
  membership_role?: "viewer" | "editor";
  last_message_preview: string | null;
};

type Message = {
  id: string;
  project_id: string;
  chat_id: string;
  role: "user" | "assistant" | "system_event";
  content_type: "text";
  content: string;
  attachments?: ChatAttachment[];
  status: "pending" | "streaming" | "completed" | "failed" | "cancelled";
  reply_to_message_id: string | null;
  run_id: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
};

type AcceptedResponse = {
  project: Project;
  chat_id: string;
  user_message: Message;
  run_id: string;
  stream_url: string;
};

type RunStreamTarget = Pick<AcceptedResponse, "project" | "chat_id" | "run_id" | "stream_url">;

type CancelledRun = { run_id: string; status: "cancelled" };

type LocalChatMessage = {
  id: string;
  chat_id: string;
  role: "user" | "assistant";
  content_type: "text";
  content: string;
  attachments?: ChatAttachment[];
  web_search?: boolean;
  text_action?: KosmoraComposerActionsValue["text_action"];
  status: "pending" | "streaming" | "completed" | "failed" | "cancelled";
  run_id: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
};

type ProjectProposal = {
  content: string;
  assessment: TaskComplexity;
  attachments?: ChatAttachment[];
  /** Explicitly chosen number of preceding messages carried into the project. */
  historyCount: 0 | 4 | 8;
};

type ChatMode = "kosmora" | "work" | "coscode";
type LocalChatSession = {
  mode?: ChatMode;
  id: string;
  title: string;
  messages: LocalChatMessage[];
  projectProposal: ProjectProposal | null;
  created_at: string;
  updated_at: string;
  last_message_preview?: string | null;
  project_id?: string | null;
  confidential?: boolean;
};

type GeneralChatAcceptedResponse = {
  chat: Pick<LocalChatSession, "id" | "title" | "created_at" | "updated_at" | "mode">;
  user_message: LocalChatMessage;
  run_id: string;
  stream_url: string;
};

type GeneralChatDetail = {
  chat: Pick<LocalChatSession, "id" | "title" | "created_at" | "updated_at" | "mode">;
  messages: LocalChatMessage[];
};

type ProjectDetail = { project: Project; chat_id: string; messages: Message[] };

type AutonomyProfile = {
  base_level: "A0" | "A1" | "A2" | "A3" | "A4" | "A5" | "A6";
  version: number;
};

type ModelRuntimeStatus = {
  mode: "mock" | "openai-compatible" | "anthropic-compatible";
  provider: string;
  model: string;
  credential_configured: boolean;
  fallback_to_mock: boolean;
};

type CompletedRoute = { provider: string; model: string };

type RunPhase = "idle" | "queued" | "running" | "streaming" | "completed" | "failed" | "cancelled";
type ProjectView = "chat" | "plan" | "project" | "context";
type ProjectTabKeyEvent = {
  key: string;
  currentTarget: HTMLButtonElement;
  preventDefault(): void;
};

const PROJECT_VIEW_ORDER: ProjectView[] = ["chat", "plan", "project", "context"];
type WorkspaceSurface = "manager" | ToolSurface;

const SURFACE_TITLE: Record<WorkspaceSurface, string> = {
  manager: "Kosmora",
  research: "Deep Research",
  presentations: "Презентации",
  gallery: "Галерея",
  documents: "Документы",
  tables: "Таблицы",
  canvas: "Canvas",
  forma: "3D-модели",
  sites: "Сайты",
  games: "Games",
  studio: "Kosmora Studio",
  files: "Анализ файлов",
  skills: "Skills",
  code: "Koscode",
  work: "Koswork",
  images: "Изображения",
  video: "Видео",
  sound: "Sound",
  music: "Music",
  "multi-agent": "Stars",
  apps: "Интеграции",
  features: "Возможности",
  settings: "Настройки"
};

const isProjectView = (value: string | null): value is ProjectView =>
  value === "chat" || value === "plan" || value === "project" || value === "context";

const replaceConsoleRoute = (
  projectId: string | null,
  view: ProjectView = "chat",
  generalChatId: string | null = null
): void => {
  let route = projectId
    ? `/?project=${encodeURIComponent(projectId)}&view=${encodeURIComponent(view)}`
    : generalChatId
      ? `/?chat=${encodeURIComponent(generalChatId)}`
      : "/";
  const currentParams = new URLSearchParams(window.location.search);
  const messageId = currentParams.get("message");
  if (
    messageId &&
    (projectId
      ? view === "chat" && currentParams.get("project") === projectId
      : generalChatId && currentParams.get("chat") === generalChatId)
  )
    route += "&message=" + encodeURIComponent(messageId);
  const mode = currentParams.get("mode");
  if (mode && ["kosmora", "work", "coscode"].includes(mode))
    route += `${route.includes("?") ? "&" : "?"}mode=${encodeURIComponent(mode)}`;
  if (currentParams.get("space") === "coscode")
    route += `${route.includes("?") ? "&" : "?"}space=coscode`;
  const planId = currentParams.get("plan");
  if (projectId && currentParams.get("project") === projectId && planId)
    route += `&plan=${encodeURIComponent(planId)}`;
  const workId = currentParams.get("work");
  if (projectId && view === "plan" && currentParams.get("project") === projectId && workId)
    route += `&work=${encodeURIComponent(workId)}`;
  const workProject = currentParams.get("work_project");
  if (
    generalChatId &&
    currentParams.get("chat") === generalChatId &&
    messageId &&
    workId &&
    workProject
  ) {
    route += `&work=${encodeURIComponent(workId)}&work_project=${encodeURIComponent(workProject)}`;
  }
  if (currentParams.get("context_preview") === "1")
    route += `${route.includes("?") ? "&" : "?"}context_preview=1`;
  window.history.replaceState(window.history.state, "", route);
};

type PendingConfirmation = {
  confirmation_id: string;
  operation_id: string;
  intent: { capability_ids: string[]; purpose: string };
  requires_step_up: boolean;
  expires_at: string;
};

type RecoveryRequiredOperation = {
  operation_id: string;
  capability_ids: string[];
  reasons: string[];
  reserved_at: string;
};

type PolicySignals = {
  pendingConfirmations: PendingConfirmation[] | null;
  recoveryRequired: RecoveryRequiredOperation[] | null;
};

type DemoManagerArtifact = {
  artifact_id: string;
  task_id: string;
  kind: "plan" | "analysis" | "handoff" | "checkpoint";
  content: string;
  created_at: string;
};

type DemoManagerRun = {
  demo_run_id: string;
  project_id: string;
  source_run_id: string;
  owner_goal: string;
  graph: {
    nodes: Array<{
      task_id: string;
      assigned_role: "manager" | "analyst" | "architect" | "researcher" | "critic";
      expected_output_kinds: string[];
    }>;
  };
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  checkpoint: { checkpoint_id: string; created_at: string } | null;
  artifacts: DemoManagerArtifact[];
  updated_at: string;
};

const EMPTY_POLICY_SIGNALS: PolicySignals = { pendingConfirmations: null, recoveryRequired: null };

const DEMO_RUN_STATUS_LABEL: Record<DemoManagerRun["status"], string> = {
  queued: "План готов к запуску",
  running: "Менеджер отвечает",
  succeeded: "Завершён с checkpoint",
  failed: "Требует внимания",
  cancelled: "Остановлен владельцем"
};

const RUN_PHASE_LABEL: Record<RunPhase, string> = {
  idle: "Готов",
  queued: "В очереди",
  running: "Менеджер отвечает",
  streaming: "Менеджер отвечает · поток",
  completed: "Ответ получен",
  failed: "Ошибка запуска",
  cancelled: "Остановлен"
};

const CHAT_RUN_PHASE_LABEL: Record<RunPhase, string> = {
  ...RUN_PHASE_LABEL,
  running: "Kosmora отвечает",
  streaming: "Kosmora отвечает · поток"
};

const PROJECT_STATUS_LABEL: Record<Project["status"], string> = {
  DRAFT: "Черновик",
  ACTIVE: "Активен",
  FAILED: "Требует внимания",
  ARCHIVED: "В архиве"
};

const SparkIcon = () => <WorkspaceIcon name="cosmora" />;

const GridIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <rect x="3" y="3" width="7" height="7" rx="2" />
    <rect x="14" y="3" width="7" height="7" rx="2" />
    <rect x="3" y="14" width="7" height="7" rx="2" />
    <rect x="14" y="14" width="7" height="7" rx="2" />
  </svg>
);

const ShieldIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <path d="M12 3 5 6v5c0 4.8 2.8 8.1 7 10 4.2-1.9 7-5.2 7-10V6l-7-3Z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const FoldIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.65"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2.75" y="3.75" width="18.5" height="16.5" rx="4" />
    <path d="M9 4v16" />
    <path className="fold-mark" d="m16.5 9-3 3 3 3" />
  </svg>
);
const SendIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <path
      d="M12 19V5m-6 6 6-6 6 6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ToolIcon = ({ kind }: { kind: ToolSurface | "projects" | "new-chat" | "chats" }) => (
  <WorkspaceIcon name={kind} />
);

const PinIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path
      d="M8 3h8l-1 6 3 3v2H6v-2l3-3-1-6ZM12 14v7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const safeApiErrorMessage = (status: number): string => {
  if (status === 401 || status === 403) return "Недостаточно прав для этого действия.";
  if (status === 404) return "Запрошенные данные не найдены.";
  if (status === 409) return "Состояние изменилось. Обновите данные и повторите попытку.";
  if (status === 429) return "Слишком много запросов. Повторите попытку позже.";
  if (status >= 500) return "Сервис временно недоступен. Повторите попытку.";
  return "Не удалось выполнить запрос. Проверьте данные и повторите попытку.";
};

class ConsoleApiError extends Error {
  constructor(readonly status: number) {
    super(safeApiErrorMessage(status));
  }
}

const api = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && init.body !== null && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, {
    ...init,
    headers
  });
  if (!response.ok) throw new ConsoleApiError(response.status);
  return (await response.json()) as T;
};

const safeStreamUrl = (value: string, expectedPrefix: string): string | null => {
  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    if (!parsed.pathname.startsWith(expectedPrefix)) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
};

const clientId = (): string =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `client-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const SIDEBAR_SECTIONS_STORAGE_KEY = "cosmora:sidebar-sections";
const WORKSPACE_SURFACE_STORAGE_KEY = "cosmora:workspace-surface";
const COMPOSER_DRAFT_STORAGE_PREFIX = "cosmora:composer-draft:";
const EMPTY_LOCAL_CHAT_MESSAGES: LocalChatMessage[] = [];
const DEFAULT_COMPOSER_ACTIONS: KosmoraComposerActionsValue = {
  web_search: false,
  text_action: null
};

const composerDraftStorageKey = (projectId: string | null, chatId: string | null): string =>
  `${COMPOSER_DRAFT_STORAGE_PREFIX}${projectId ? `project:${projectId}` : chatId ? `chat:${chatId}` : "new-chat"}`;

const isToolSurface = (value: string | null): value is ToolSurface =>
  // Hidden legacy media links retain access to saved work; they are not navigation entries.
  value === "sound" ||
  value === "music" ||
  value === "video" ||
  COMPOSER_SKILLS.some((item) => item.id === value) ||
  TOOL_ITEMS.some((item) => item.id === value);
/** Legacy `?surface=studio` links: the overview page was removed, so they open
 * the first real Studio tool. Keeps shared links working without the catalog. */
const resolveToolSurface = (value: string | null): ToolSurface | null => {
  const resolved = value === "studio" ? "files" : value;
  return isToolSurface(resolved) ? resolved : null;
};

const greetingSeed = (): number => {
  if (typeof crypto.getRandomValues === "function") {
    return crypto.getRandomValues(new Uint32Array(1))[0] ?? Date.now();
  }
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
};

const displayedContent = (message: Message): string | null => {
  if (message.status === "failed" && message.error_code === "MEMORY_CONTEXT_INCOMPLETE")
    return "Обязательные записи памяти не поместились. Сократите закреплённые записи или измените выбранные источники в настройках памяти.";
  if (message.status === "cancelled") return "Запуск остановлен владельцем.";
  if (message.status === "failed")
    return message.error_code === "CONTEXT_TOO_LARGE"
      ? "Сообщение и материалы слишком большие. Сократите текст или число файлов и повторите отправку."
      : message.error_code === "ROUTE_UNAVAILABLE"
        ? "Для этого запроса нет доступного маршрута модели с нужными возможностями."
        : "Запуск завершился с ошибкой.";
  if (message.content) return message.content;
  return null;
};

const chatActionFailure = (code: string | null): string | null => {
  if (code === "SEARCH_EMPTY") return "Поиск не нашёл источников по этому запросу.";
  if (code === "SEARCH_UNAVAILABLE") return "Поиск сейчас недоступен. Попробуйте позже.";
  return null;
};

const displayedGeneralContent = (message: LocalChatMessage): string | null => {
  const actionFailure = message.status === "failed" && chatActionFailure(message.error_code);
  if (actionFailure) return actionFailure;
  if (message.status === "failed" && message.error_code === "MEMORY_CONTEXT_INCOMPLETE")
    return "Обязательные записи памяти не поместились. Сократите закреплённые записи или измените выбранные источники в настройках памяти.";
  if (message.status === "failed" && message.error_code?.startsWith("IMAGE_"))
    return message.error_code === "IMAGE_REFERENCES_UNSUPPORTED"
      ? "Этот режим пока создаёт изображения по текстовому описанию. Уберите вложения и повторите запрос."
      : message.error_code === "IMAGE_PROMPT_TOO_LONG"
        ? "Сократите описание изображения до 2000 символов."
        : "Не удалось создать изображение. Автоматического повторного списания не было; можно повторить запрос вручную.";
  if (message.status === "failed" && message.error_code?.startsWith("STUDIO_")) {
    return (
      (
        {
          STUDIO_COMMAND_INVALID:
            "Проверьте команду Studio, её параметры и отметку --paid:. Команды не принимают вложения.",
          STUDIO_UNAVAILABLE: "Провайдер этой операции Studio сейчас недоступен.",
          STUDIO_BUSY: "Другая задача Studio выполняется. Проверьте историю.",
          STUDIO_OUTCOME_UNKNOWN:
            "Исход операции у провайдера неизвестен. Проверьте историю Studio перед повторным запуском.",
          STUDIO_GENERATION_FAILED: "Studio не смогла получить файл. Проверьте историю."
        } as Record<string, string>
      )[message.error_code] ?? "Не удалось выполнить команду Studio."
    );
  }
  if (message.status === "failed" && message.error_code === "MEDIA_UNAVAILABLE")
    return "Генерация изображений сейчас недоступна. Текстовый чат продолжает работать.";
  if (message.status === "cancelled") return "Ответ остановлен владельцем.";
  if (message.status === "failed")
    return message.error_code === "CONTEXT_TOO_LARGE"
      ? "Сообщение и материалы слишком большие. Сократите текст или число файлов и повторите отправку."
      : message.error_code === "ROUTE_UNAVAILABLE"
        ? "Для этого запроса нет доступного маршрута модели с нужными возможностями."
        : "Ответ завершился с ошибкой.";
  return message.content || null;
};

const latestDemoSource = (messages: Message[]): Message | null =>
  [...messages].reverse().find((message) => message.role === "user" && message.run_id !== null) ??
  null;

const messagePlaceholder = (
  id: string,
  projectId: string,
  chatId: string,
  runId: string
): Message => {
  const timestamp = new Date().toISOString();
  return {
    id,
    project_id: projectId,
    chat_id: chatId,
    role: "assistant",
    content_type: "text",
    content: "",
    status: "streaming",
    reply_to_message_id: null,
    run_id: runId,
    error_code: null,
    created_at: timestamp,
    updated_at: timestamp
  };
};

const generalMessagePlaceholder = (id: string, chatId: string, runId: string): LocalChatMessage => {
  const timestamp = new Date().toISOString();
  return {
    id,
    chat_id: chatId,
    role: "assistant",
    content_type: "text",
    content: "",
    status: "streaming",
    run_id: runId,
    error_code: null,
    created_at: timestamp,
    updated_at: timestamp
  };
};

export default function Home() {
  const [supplierSelection, setSupplierSelection] = useState<{
    chatId: string;
    messageId: string;
  } | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const executionGate = useExecutionGate(activeProject?.id);
  const [chatId, setChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [autonomyProfile, setAutonomyProfile] = useState<AutonomyProfile | null>(null);
  const [policySignals, setPolicySignals] = useState<PolicySignals>(EMPTY_POLICY_SIGNALS);
  const [demoRuns, setDemoRuns] = useState<DemoManagerRun[]>([]);
  const [demoActionPending, setDemoActionPending] = useState(false);
  const [draft, setDraft, latestDraftRef] = useLiveComposerText();
  const [draftActions, setDraftActions] = useState(
    () => new Map<string, KosmoraComposerActionsValue>()
  );
  const [draftOwnerScope, setDraftOwnerScope] = useState<string | null | undefined>(undefined);
  const [draftStorageReadyKey, setDraftStorageReadyKey] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [draftRecoveryNotice, setDraftRecoveryNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialRouteReady, setInitialRouteReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<ModelRuntimeStatus | null>(null);
  const [, setLastCompletedRoute] = useState<CompletedRoute | null>(null);
  const [runPhase, setRunPhase] = useState<RunPhase>("idle");
  const [progressEvents, setLiveProgress] = useState<LiveProgress[]>([]);
  const liveProgress = progressEvents.at(-1);
  const [away, setAway] = useState(false);
  const [projectView, setProjectView] = useState<ProjectView>("chat");
  /** Новый чат, который ещё не создан, но должен родиться в папке проекта. */
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null);
  /** Развёрнутая папка проекта в навигации, независимо от активного экрана. */
  const [openProjectFolderId, setOpenProjectFolderId] = useState<string | null>(null);
  const [contextPreview, setContextPreview] = useState(false);
  useEffect(() => {
    setContextPreview(new URLSearchParams(window.location.search).get("context_preview") === "1");
  }, []);
  const sidebarWidth = useSidebarWidth();
  const sidebarCollapse = useSidebarCollapse();
  const folded =
    sidebarWidth.preview === null ? sidebarCollapse.collapsed : sidebarWidth.preview === 0;
  useEffect(() => {
    const reopen = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        sidebarCollapse.toggle();
      }
    };
    window.addEventListener("keydown", reopen);
    return () => window.removeEventListener("keydown", reopen);
  }, [sidebarCollapse.toggle]);
  const [tablesFirst, setTablesFirst] = useState(false);
  const [accountTab, setAccountTab] = useState("general");
  const [surface, setSurface] = useState<WorkspaceSurface>("manager");
  const [chatMode, setChatMode] = useState<ChatMode>("kosmora");
  const [codeSpace, setCodeSpace] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [greeting, setGreeting] = useState("Чем могу помочь?");
  const [greetingProfile, setGreetingProfile] = useState<GreetingProfile | null>(null);
  const [localChats, setLocalChats] = useState<LocalChatSession[]>([]);
  const chatNavigation = useChatNavigation();
  const pins = chatNavigation.navigation;
  const pinsHydrated = chatNavigation.ready;
  const pinNotice = chatNavigation.notice;
  const [contextChatId, setContextChatId] = useState<string | null>(null);
  const [activeLocalChatId, setActiveLocalChatId] = useState<string | null>(null);
  const [branchSelection, setBranchSelection] = useState<{
    chatId: string;
    message: LocalChatMessage;
  } | null>(null);
  const [localChatsHydrated, setLocalChatsHydrated] = useState(false);
  const [chatsExpanded, setChatsExpanded] = useState(true);
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  // Keep only the origin in memory. The composer remains the sole owner of its text and file bytes.
  const [skillOrigin, setSkillOrigin] = useState<{
    scope: string;
    path: string;
    mode: ChatMode;
    codeSpace: boolean;
  } | null>(null);
  const [studioDrafts] = useState(() => new Map<string, string>());
  const [navigationQuery, setNavigationQuery] = useState("");
  const [preferences, setPreferences] = useState<UiPreferences>({
    compact: false,
    largeText: false
  });
  const [preferencesNotice, setPreferencesNotice] = useState("");
  const [sidebarSectionsHydrated, setSidebarSectionsHydrated] = useState(false);
  const [workspaceSurfaceHydrated, setWorkspaceSurfaceHydrated] = useState(false);
  const streamRef = useRef<EventSource | null>(null);
  const terminalRunRef = useRef<TerminalRunObservation | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  useOrbitArrival(workspaceRef, `${surface}:${activeLocalChatId ?? activeProject?.id ?? "new"}`);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const followMessagesRef = useRef(true);
  const focusedHistoryTarget = useRef<string | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);

  const [voiceOwner, setVoiceOwner] = useState<string | null>(null);
  const [voiceAssistantOpen, setVoiceAssistantOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [searchVisible, showSearch] = useState(false);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const sort = useChatOrder();
  const fold = useRef<HTMLButtonElement>(null);
  const unfold = useRef<HTMLButtonElement>(null);
  function togglePanel() {
    sidebarCollapse.toggle();
    requestAnimationFrame(() =>
      (sidebarCollapse.collapsed ? fold : unfold).current?.focus({ preventScroll: true })
    );
  }
  function toggleSearch() {
    if (searchVisible) {
      setNavigationQuery("");
      window.requestAnimationFrame(() => {
        if (!navigationSearchRef.current && document.activeElement === document.body)
          searchTrigger.current?.focus({ preventScroll: true });
      });
      searchTrigger.current?.focus({ preventScroll: true });
    }
    showSearch(!searchVisible);
  }
  const navigationSearchRef = useRef<HTMLInputElement | null>(null);
  const viewEpochRef = useRef(0);
  const selectedProjectRef = useRef<string | null>(null);
  const viewRequestRef = useRef(0);
  const initialRouteHandledRef = useRef(false);
  const previousGreetingRef = useRef<string | null>(null);
  const greetingInitializedRef = useRef(false);
  const submitPendingRef = useRef(false);
  const pendingChatSendRef = useRef<{
    path: string;
    payload: string;
    id: string;
  } | null>(null);
  const projectPromotionPendingRef = useRef(false);
  const activeLocalChat = localChats.find((chat) => chat.id === activeLocalChatId) ?? null;
  const navigationSearch = navigationQuery.trim().toLocaleLowerCase("ru");
  const spaceChats = orderChats(
    localChats.filter((chat) =>
      codeSpace ? ["coscode", "work"].includes(chat.mode ?? "kosmora") : chat.mode !== "coscode"
    ),
    sort.order
  );
  const matchingChats = pinsFirst(
    spaceChats.filter(
      (chat) => !navigationSearch || chat.title.toLocaleLowerCase("ru").includes(navigationSearch)
    ),
    pins.chats
  );
  const matchingProjects = pinsFirst(
    navigationSearch
      ? projects.filter((project) =>
          project.title.toLocaleLowerCase("ru").includes(navigationSearch)
        )
      : projects,
    pins.projects
  );
  const localChatMessages = activeLocalChat?.messages ?? EMPTY_LOCAL_CHAT_MESSAGES;
  const queueMessages = activeProject ? messages : localChatMessages;
  const proposalCards = useProposalInbox(
    activeProject?.id ?? (activeLocalChat?.confidential ? null : activeLocalChat?.project_id),
    activeProject ? "project_chat" : "chat",
    queueMessages.findLast(
      (message) => message.role === "assistant" && message.status === "completed"
    )?.run_id
  );
  const queuedChatMessages = queueMessages.filter(
    (message) =>
      message.role === "user" &&
      message.run_id &&
      message.run_id !== activeRunId &&
      !queueMessages.some(
        (candidate) => candidate.run_id === message.run_id && candidate.role === "assistant"
      )
  );
  const projectProposal = activeLocalChat?.projectProposal ?? null;
  const composerDraftKey = pendingProjectId
    ? `${COMPOSER_DRAFT_STORAGE_PREFIX}project-new-chat:${pendingProjectId}`
    : composerDraftStorageKey(activeProject?.id ?? selectedProjectRef.current, activeLocalChatId);
  const accountDraftKey = browserComposerDraftKey(composerDraftKey, draftOwnerScope ?? null);
  const privateChatDraft = activeLocalChat?.confidential === true;
  useEffect(() => {
    if (privateChatDraft && draftOwnerScope && activeLocalChatId)
      clearStudioChatDrafts(draftOwnerScope, activeLocalChatId, studioDrafts);
  }, [privateChatDraft, draftOwnerScope, activeLocalChatId, studioDrafts]);
  const browserDraftKey =
    privateChatDraft || (activeLocalChatId && !activeLocalChat) ? null : accountDraftKey;
  const taskPlan = useChatTaskPlan(
    activeProject?.id ?? null,
    projectView === "chat" && surface === "manager"
  );
  const composerActions = draftActions.get(composerDraftKey) ?? DEFAULT_COMPOSER_ACTIONS;
  const updateDraftActions = (
    key: string,
    actions: KosmoraComposerActionsValue,
    expected?: KosmoraComposerActionsValue
  ) => {
    setDraftActions((current) => {
      const previous = current.get(key) ?? DEFAULT_COMPOSER_ACTIONS;
      if ((expected && previous !== expected) || previous === actions) return current;
      const next = new Map(current);
      next.delete(key);
      if (actions.web_search || actions.text_action) next.set(key, actions);
      return next.size > DRAFT_LIMITS.entries
        ? new Map([...next].slice(-DRAFT_LIMITS.entries))
        : next;
    });
  };
  // No confirmed browser owner is a usable in-memory scope, not a pending lookup.
  const attachmentOwner = draftOwnerScope === undefined ? "pending" : (draftOwnerScope ?? "memory");
  const tabProjectId =
    privateChatDraft || attachmentOwner === "pending" || (activeLocalChatId && !activeLocalChat)
      ? null
      : (activeProject?.id ??
        (activeLocalChatId ? activeLocalChat?.project_id : pendingProjectId) ??
        null);
  const attachmentScope = `${composerDraftKey}:${attachmentOwner}:${privateChatDraft}:${viewEpochRef.current}`;
  const chatAttachments = useChatAttachments(attachmentScope);
  // An accepted run can stream while the next draft is being prepared. Keep the
  // picker locked during the initial POST, before the conversation is known.
  const attachmentInputDisabled =
    loading ||
    !initialRouteReady ||
    draftStorageReadyKey !== attachmentScope ||
    (sending && (!activeRunId || (!activeLocalChatId && !activeProject)));
  const origin =
    skillOrigin?.scope === attachmentScope && COMPOSER_SKILLS.some((item) => item.id === surface)
      ? skillOrigin
      : null;
  useEffect(() => {
    if (skillOrigin && !origin) setSkillOrigin(null);
  }, [origin, skillOrigin]);
  const pendingComposeRef = useRef<{
    prompt: string;
    files: ChatAttachment[];
    epoch: number;
    ownerScope: typeof draftOwnerScope;
  } | null>(null);
  const acceptedDraftRef = useRef<{
    key: string;
    text: string;
    revision: number;
    files: ChatAttachment[];
  } | null>(null);
  const pendingComposerFocusRef = useRef(false);
  const draftRecoveryKeyRef = useRef<string | null>(null);
  const draftEpoch = viewEpochRef.current;
  const tools = usePersonalTools(
    attachmentOwner,
    JSON.stringify([attachmentOwner, draftEpoch, privateChatDraft, activeProject?.id]),
    !activeProject &&
      !pendingProjectId &&
      !activeLocalChat?.project_id &&
      !privateChatDraft &&
      attachmentOwner !== "pending",
    localChatMessages,
    draft,
    activeLocalChatId
  );
  const saveBrowserDraft = useBrowserComposerDraft(() => {
    if (
      desktopDraftBridge(window) ||
      !browserDraftKey ||
      draftStorageReadyKey !== attachmentScope ||
      viewEpochRef.current !== draftEpoch
    )
      return null;
    const latest = latestDraftRef.current;
    if (
      acceptedDraftRef.current?.key === composerDraftKey &&
      acceptedDraftRef.current.revision === latest.revision &&
      acceptedDraftRef.current.text === latest.text &&
      acceptedDraftRef.current.files === chatAttachments.snapshotFiles()
    )
      return null;
    return {
      key: browserDraftKey,
      text: latest.text,
      revision: latest.revision,
      files: chatAttachments.snapshotFiles(),
      actions: composerActions
    };
  }, setDraftNotice);
  const updateDraftFromInput = (event: FormEvent<HTMLTextAreaElement>) => {
    setDraftRecoveryNotice(null);
    const value = event.currentTarget.value;
    if (latestDraftRef.current.text !== value) setDraft(value);
    saveBrowserDraft();
  };

  useEffect(() => {
    const field = composerRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(176, Math.max(56, field.scrollHeight))}px`;
  }, [draft, surface, activeProject?.id, localChatMessages.length]);
  const changePin = (kind: "chats" | "projects", id: string) => {
    void chatNavigation.mutate(`/api/v1/chat-navigation/pins/${kind}/${encodeURIComponent(id)}`, {
      pinned: !pins[kind].includes(id)
    });
  };

  useEffect(() => {
    setDraftStorageReadyKey(null);
    acceptedDraftRef.current = null;
    const native = desktopDraftBridge(window);
    const scope = nativeDraftScope(composerDraftKey);
    if (native) {
      // The pre-v0.11.1 localStorage drafts have no owner ID; removing them even
      // before login prevents the next account from reading their contents.
      try {
        purgeUnscopedLegacyDrafts(window.localStorage);
      } catch {
        /* best effort */
      }
      setDraft("");
      chatAttachments.replace([]); // Never restore file bytes into a native text-only draft.
      setDraftRecoveryNotice(null);
      let cancelled = false;
      if (!scope) {
        setDraftRecoveryNotice("Недопустимый идентификатор черновика.");
        setDraftStorageReadyKey(attachmentScope);
        return;
      }
      void native
        .load(scope)
        .then((result) => {
          if (cancelled) return;
          if (result.ok) {
            setDraft(result.text ?? "");
            setDraftRecoveryNotice(
              result.text ? "Восстановлен локальный текстовый черновик Windows." : null
            );
          } else {
            setDraftRecoveryNotice(
              result.message ?? "Для восстановления требуется подтверждённый вход."
            );
          }
        })
        .catch(() => {
          if (!cancelled) setDraftRecoveryNotice("Черновик Windows пока недоступен.");
        })
        .finally(() => {
          if (!cancelled) setDraftStorageReadyKey(attachmentScope);
        });
      return () => {
        cancelled = true;
      };
    }
    if (draftOwnerScope === undefined || (activeLocalChatId && !activeLocalChat)) return;
    if (!browserDraftKey) {
      setDraft("");
      chatAttachments.replace([]);
      setDraftRecoveryNotice(null);
      setDraftNotice(
        privateChatDraft
          ? "Черновик конфиденциального чата хранится только в этой вкладке."
          : "Черновик не сохранится без подтверждённого профиля."
      );
      if (privateChatDraft && accountDraftKey) {
        try {
          clearComposerDraft(window.localStorage, accountDraftKey);
        } catch {
          /* Browser policy may block storage. */
        }
      }
      setDraftStorageReadyKey(attachmentScope);
      return;
    }
    setDraftNotice(null);
    try {
      const saved = readComposerDraft(window.localStorage, browserDraftKey);
      setDraft(saved.text);
      chatAttachments.replace(saved.files);
      if ("actions" in saved && saved.actions) updateDraftActions(composerDraftKey, saved.actions);
      const sameScope = draftRecoveryKeyRef.current === browserDraftKey;
      draftRecoveryKeyRef.current = browserDraftKey;
      // Strict-mode remount/reconciliation must not erase a recovery warning after
      // the available text has already been saved without the damaged materials.
      setDraftRecoveryNotice((current) => saved.notice ?? (sameScope ? current : null));
    } catch {
      setDraftRecoveryNotice("Сохранение черновика в этом браузере недоступно.");
    }
    setDraftStorageReadyKey(attachmentScope);
  }, [attachmentScope, browserDraftKey]);
  useLocalVaultContext(
    initialRouteReady &&
      !loading &&
      !sending &&
      surface === "manager" &&
      draftStorageReadyKey === attachmentScope,
    draft,
    setDraft
  );

  useEffect(() => {
    const pending = pendingComposeRef.current;
    if (
      !pending ||
      pending.epoch !== draftEpoch ||
      pending.epoch !== viewEpochRef.current ||
      pending.ownerScope !== draftOwnerScope ||
      composerDraftKey !== composerDraftStorageKey(null, null) ||
      draftStorageReadyKey !== attachmentScope
    )
      return;
    pendingComposeRef.current = null;
    setDraft(pending.prompt);
    chatAttachments.replace(pending.files);
    pendingComposerFocusRef.current = true;
    // Consume only after the new chat scope and its draft hydration have settled.
  }, [
    attachmentScope,
    chatAttachments,
    composerDraftKey,
    draftEpoch,
    draftOwnerScope,
    draftStorageReadyKey
  ]);

  useEffect(() => {
    if (
      !pendingComposerFocusRef.current ||
      surface !== "manager" ||
      loading ||
      !initialRouteReady ||
      draftStorageReadyKey !== attachmentScope
    )
      return;
    const frame = window.requestAnimationFrame(() => {
      const composer = composerRef.current;
      if (!composer || composer.disabled) return;
      composer.focus();
      pendingComposerFocusRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [attachmentScope, draftStorageReadyKey, initialRouteReady, loading, surface]);

  useEffect(() => {
    if (draftStorageReadyKey !== attachmentScope) return;
    const native = desktopDraftBridge(window);
    if (native) {
      const scope = nativeDraftScope(composerDraftKey);
      if (!scope) return;
      const flush = () => {
        // Do not resurrect a server-acknowledged message if the window closes
        // before React has committed the empty composer after acceptance.
        if (
          acceptedDraftRef.current?.key === composerDraftKey &&
          acceptedDraftRef.current.revision === latestDraftRef.current.revision &&
          acceptedDraftRef.current.text === latestDraftRef.current.text &&
          acceptedDraftRef.current.files === chatAttachments.snapshotFiles()
        )
          return;
        if (viewEpochRef.current === draftEpoch) native.flush(scope, latestDraftRef.current.text);
      };
      window.addEventListener("pagehide", flush);
      let cancelled = false;
      const timer = window.setTimeout(() => {
        // A POST still in flight can have been accepted even if its HTTP response was lost.
        // Do not race a delayed autosave against a server-acknowledged clear.
        if (
          viewEpochRef.current !== draftEpoch ||
          submitPendingRef.current ||
          (acceptedDraftRef.current?.key === composerDraftKey &&
            acceptedDraftRef.current.revision === latestDraftRef.current.revision &&
            acceptedDraftRef.current.text === latestDraftRef.current.text &&
            acceptedDraftRef.current.files === chatAttachments.snapshotFiles())
        )
          return;
        if (!latestDraftRef.current.text) acceptedDraftRef.current = null;
        void native
          .save(scope, latestDraftRef.current.text)
          .then((result) => {
            if (!cancelled)
              setDraftNotice(
                result.ok ? null : (result.message ?? "Не удалось сохранить черновик Windows.")
              );
          })
          .catch(() => {
            if (!cancelled) setDraftNotice("Не удалось сохранить черновик Windows.");
          });
      }, 300);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
        window.removeEventListener("pagehide", flush);
      };
    }
    saveBrowserDraft();
  }, [
    attachmentScope,
    composerDraftKey,
    draft,
    draftStorageReadyKey,
    chatAttachments.files,
    composerActions,
    saveBrowserDraft,
    draftEpoch,
    latestDraftRef
  ]);

  useEffect(() => {
    try {
      const raw: unknown = JSON.parse(
        window.localStorage.getItem("cosmora:ui-preferences") ?? "{}"
      );
      if (raw && typeof raw === "object") {
        const value = raw as Record<string, unknown>;
        setPreferences({ compact: value.compact === true, largeText: value.largeText === true });
      }
    } catch {
      /* Keep defaults when storage is unavailable or malformed. */
    }
  }, []);

  const updatePreferences = (value: UiPreferences): void => {
    setPreferences(value);
    try {
      window.localStorage.setItem("cosmora:ui-preferences", JSON.stringify(value));
      setPreferencesNotice("Настройки сохранены в этом браузере.");
    } catch {
      setPreferencesNotice("Настройки применены. Сохранение в браузере недоступно.");
    }
  };

  const rotateGreeting = useCallback((): void => {
    const next = chooseGreeting({
      seed: greetingSeed(),
      hour: new Date().getHours(),
      previous: previousGreetingRef.current
    });
    previousGreetingRef.current = next;
    setGreeting(next);
    try {
      window.sessionStorage.setItem("cosmora:last-greeting", next);
    } catch {
      // Greeting rotation remains usable when session storage is unavailable.
    }
  }, []);

  const loadProjects = useCallback(async () => {
    const data = await api<{ items: ProjectSummary[] }>("/api/v1/projects");
    setProjects(data.items);
  }, []);

  const loadGeneralChats = useCallback(async () => {
    const data = await api<{
      items: Array<
        Pick<
          LocalChatSession,
          "id" | "title" | "created_at" | "updated_at" | "mode" | "project_id" | "confidential"
        > & {
          last_message_preview: string | null;
        }
      >;
    }>("/api/v1/chats");
    setLocalChats((current) =>
      data.items.map((chat) => {
        const existing = current.find((candidate) => candidate.id === chat.id);
        return {
          ...chat,
          messages: existing?.messages ?? [],
          projectProposal: existing?.projectProposal ?? null
        };
      })
    );
    setLocalChatsHydrated(true);
  }, []);

  const draftScopeRequestRef = useRef(0);
  const reloadShellData = useCallback(async (): Promise<void> => {
    const scopeRequest = ++draftScopeRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      purgeLegacySupplierHandoffs(window.sessionStorage);
    } catch {
      // The browser can deny local draft storage.
    }
    try {
      await Promise.all([
        loadProjects(),
        loadGeneralChats(),
        // The Windows bridge owns its draft identity. A browser scope changing
        // while its IPC read is pending must not restart native hydration.
        api<{ scope?: unknown } | null>("/api/v1/ui/composer-draft-scope", {
          cache: "no-store",
          signal: AbortSignal.timeout(3000)
        })
          .then((data) => {
            if (scopeRequest !== draftScopeRequestRef.current) return;
            const scope = data?.scope;
            const validScope =
              typeof scope === "string" && (scope === "local" || /^[a-f0-9]{64}$/u.test(scope))
                ? scope
                : null;
            setVoiceOwner(validScope);
            if (!desktopDraftBridge(window)) setDraftOwnerScope(validScope);
          })
          .catch(() => {
            if (scopeRequest === draftScopeRequestRef.current) {
              setVoiceOwner(null);
              if (!desktopDraftBridge(window)) setDraftOwnerScope(null);
            }
          }),
        api<ModelRuntimeStatus>("/api/v1/model-runtime").then(setRuntime),
        api<{ settings?: GreetingProfile }>("/api/v1/personal-settings")
          .then((data) => setGreetingProfile(data.settings ?? null))
          .catch(() => undefined)
      ]);
    } catch {
      if (scopeRequest === draftScopeRequestRef.current)
        setError(
          "API Kosmora пока недоступен. Проверьте локальное подключение и повторите попытку."
        );
    } finally {
      // A stale request must not unlock an editor while the next owner is still loading.
      if (scopeRequest === draftScopeRequestRef.current) setLoading(false);
    }
  }, [loadGeneralChats, loadProjects]);

  useEffect(() => {
    if (greetingInitializedRef.current) return;
    greetingInitializedRef.current = true;
    try {
      previousGreetingRef.current = window.sessionStorage.getItem("cosmora:last-greeting");
    } catch {
      previousGreetingRef.current = null;
    }
    rotateGreeting();
  }, [rotateGreeting]);

  useEffect(() => {
    try {
      const saved = JSON.parse(
        window.localStorage.getItem(SIDEBAR_SECTIONS_STORAGE_KEY) ?? "{}"
      ) as { chats?: boolean; projects?: boolean };
      if (typeof saved.chats === "boolean") setChatsExpanded(saved.chats);
      if (typeof saved.projects === "boolean") setProjectsExpanded(saved.projects);
    } catch {
      // Ignore malformed local UI preferences and keep both sections open.
    }
    setSidebarSectionsHydrated(true);
  }, []);

  useEffect(() => {
    if (!sidebarSectionsHydrated) return;
    try {
      window.localStorage.setItem(
        SIDEBAR_SECTIONS_STORAGE_KEY,
        JSON.stringify({ chats: chatsExpanded, projects: projectsExpanded })
      );
    } catch {
      // Section toggles still work for the current page when storage is unavailable.
    }
  }, [chatsExpanded, projectsExpanded, sidebarSectionsHydrated]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const requestedMode = params.get("mode");
      const requestedSurface = params.get("surface");
      if (
        !isToolSurface(requestedSurface) &&
        ["kosmora", "work", "coscode"].includes(requestedMode ?? "")
      ) {
        setChatMode(requestedMode as ChatMode);
        setCodeSpace(requestedMode === "coscode" || params.get("space") === "coscode");
        setSurface("manager");
        setWorkspaceSurfaceHydrated(true);
        return;
      }
      if (requestedSurface === "work" || requestedSurface === "code") {
        setChatMode(requestedSurface === "code" ? "coscode" : "work");
        setCodeSpace(requestedSurface === "code");
        setSurface("manager");
        setWorkspaceSurfaceHydrated(true);
        return;
      }
      const resolvedSurface = resolveToolSurface(requestedSurface);
      if (resolvedSurface) {
        if (requestedSurface === "studio") {
          // Old Studio-overview links now point at the real tool, so the shared
          // URL must not keep advertising the removed catalog.
          const url = new URL(window.location.href);
          url.searchParams.set("surface", resolvedSurface);
          window.history.replaceState(window.history.state, "", url.toString());
        }
        setSurface(resolvedSurface);
        setWorkspaceSurfaceHydrated(true);
        return;
      }
      // A direct chat link wins over the last editor in this browser. An explicit
      // tool deep link (including a chat-scoped editor) was handled above.
      if (params.get("chat")) {
        setSurface("manager");
        setWorkspaceSurfaceHydrated(true);
        return;
      }
      const savedSurface = window.localStorage.getItem(WORKSPACE_SURFACE_STORAGE_KEY);
      const resolvedSaved = resolveToolSurface(savedSurface);
      if (resolvedSaved) {
        if (resolvedSaved === "work" || resolvedSaved === "code") {
          setChatMode(resolvedSaved === "code" ? "coscode" : "work");
          setCodeSpace(resolvedSaved === "code");
          setSurface("manager");
        } else setSurface(resolvedSaved);
      }
    } catch {
      // Keep Manager as the safe default when local UI storage is unavailable.
    }
    setWorkspaceSurfaceHydrated(true);
  }, []);

  useEffect(() => {
    if (!workspaceSurfaceHydrated) return;
    try {
      window.localStorage.setItem(
        WORKSPACE_SURFACE_STORAGE_KEY,
        surface === "manager"
          ? chatMode === "coscode"
            ? "code"
            : chatMode === "work"
              ? "work"
              : "manager"
          : surface
      );
    } catch {
      // Surface selection remains usable for the current page without persistence.
    }
  }, [surface, chatMode, workspaceSurfaceHydrated]);

  useEffect(() => {
    void reloadShellData();
    return () => {
      viewEpochRef.current += 1;
      streamRef.current?.close();
      streamRef.current = null;
    };
  }, [reloadShellData]);

  useEffect(() => {
    followMessagesRef.current = true;
    setAway(false);
  }, [activeLocalChatId, activeProject?.id]);
  useEffect(() => {
    if (!followMessagesRef.current) return;
    const frame = requestAnimationFrame(() => {
      const area = messagesEndRef.current?.closest<HTMLElement>(".messages");
      if (area) area.scrollTo({ top: area.scrollHeight, behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [localChatMessages, messages]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const messageId = params.get("message");
    if (!messageId || surface !== "manager") {
      focusedHistoryTarget.current = null;
      return;
    }
    const inProject =
      activeProject &&
      projectView === "chat" &&
      params.get("project") === activeProject.id &&
      messages.some((message) => message.id === messageId);
    const inChat =
      !activeProject &&
      activeLocalChatId &&
      params.get("chat") === activeLocalChatId &&
      localChatMessages.some((message) => message.id === messageId);
    if (!inProject && !inChat) return;
    const targetKey = params.toString();
    if (focusedHistoryTarget.current === targetKey) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById("chat-message-" + messageId);
      if (!target) return;
      followMessagesRef.current = false;
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
      focusedHistoryTarget.current = targetKey;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeProject, activeLocalChatId, localChatMessages, messages, projectView, surface]);

  const loadProjectView = useCallback(async (projectId: string, signal?: AbortSignal) => {
    const epoch = viewEpochRef.current;
    const requestId = ++viewRequestRef.current;
    const encodedProjectId = encodeURIComponent(projectId);
    const [detail, profileResponse, confirmationsResponse, recoveryResponse, demosResponse] =
      await Promise.all([
        api<ProjectDetail>(`/api/v1/projects/${encodedProjectId}`, { signal: signal ?? null }),
        api<{ profile: AutonomyProfile }>(`/api/v1/projects/${encodedProjectId}/autonomy-profile`, {
          signal: signal ?? null
        }).catch(() => null),
        api<{ items: PendingConfirmation[] }>(
          `/api/v1/projects/${encodedProjectId}/confirmations?status=PENDING`,
          { signal: signal ?? null }
        ).catch(() => null),
        api<{ items: RecoveryRequiredOperation[] }>(
          `/api/v1/projects/${encodedProjectId}/recovery-required?limit=50`,
          { signal: signal ?? null }
        ).catch(() => null),
        api<{ items: DemoManagerRun[] }>(`/api/v1/projects/${encodedProjectId}/manager-demo-runs`, {
          signal: signal ?? null
        }).catch(() => null)
      ]);
    if (
      epoch !== viewEpochRef.current ||
      projectId !== selectedProjectRef.current ||
      requestId !== viewRequestRef.current
    )
      return;
    const restoredRun = restoredRunState(detail.messages, terminalRunRef.current);
    if (restoredRun.activeRunId === null) {
      streamRef.current?.close();
      streamRef.current = null;
    }
    setActiveProject(detail.project);
    setChatId(detail.chat_id);
    setMessages((current) =>
      detail.messages.map((message) => {
        const live = current.find((candidate) => candidate.id === message.id);
        // A persisted snapshot can predate an already received SSE delta.
        return message.status === "streaming" &&
          live &&
          live.content.length > message.content.length
          ? { ...message, content: live.content }
          : message;
      })
    );
    setRunPhase(restoredRun.phase);
    setActiveRunId(restoredRun.activeRunId);
    setSending(restoredRun.activeRunId !== null);
    setAutonomyProfile(profileResponse?.profile ?? null);
    setPolicySignals({
      pendingConfirmations: confirmationsResponse?.items ?? null,
      recoveryRequired: recoveryResponse?.items ?? null
    });
    setDemoRuns(demosResponse?.items ?? []);
  }, []);

  const loadGeneralChatView = useCallback(async (generalChatId: string, signal?: AbortSignal) => {
    const epoch = viewEpochRef.current;
    const requestId = ++viewRequestRef.current;
    const detail = await api<GeneralChatDetail>(
      `/api/v1/chats/${encodeURIComponent(generalChatId)}`,
      { signal: signal ?? null }
    );
    if (epoch !== viewEpochRef.current || requestId !== viewRequestRef.current) return;
    setChatMode(detail.chat.mode ?? "kosmora");
    if (detail.chat.mode !== "work") setCodeSpace(detail.chat.mode === "coscode");
    const restoredRun = restoredRunState(detail.messages, terminalRunRef.current);
    if (restoredRun.activeRunId === null) {
      streamRef.current?.close();
      streamRef.current = null;
    }
    setLocalChats((current) => {
      const existing = current.find((chat) => chat.id === generalChatId);
      const updated: LocalChatSession = {
        ...detail.chat,
        last_message_preview:
          detail.messages[detail.messages.length - 1]?.content ??
          existing?.last_message_preview ??
          null,
        messages: detail.messages.map((message) => {
          const live = existing?.messages.find((candidate) => candidate.id === message.id);
          return message.status === "streaming" &&
            live &&
            live.content.length > message.content.length
            ? { ...message, content: live.content }
            : message;
        }),
        projectProposal: existing?.projectProposal ?? null
      };
      // Reading history updates cached content, not the server's activity order.
      return existing
        ? current.map((chat) => (chat.id === generalChatId ? updated : chat))
        : [...current, updated];
    });
    setRunPhase(restoredRun.phase);
    setActiveRunId(restoredRun.activeRunId);
    setSending(restoredRun.activeRunId !== null);
  }, []);

  useEffect(() => {
    if (
      !activeProject ||
      (runPhase !== "queued" && runPhase !== "running" && runPhase !== "streaming")
    ) {
      return;
    }
    const projectId = activeProject.id;
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling) return;
      polling = true;
      void loadProjectView(projectId)
        .catch(() => undefined)
        .finally(() => {
          polling = false;
        });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [activeProject, loadProjectView, runPhase]);

  useEffect(() => {
    if (
      activeProject ||
      !activeLocalChatId ||
      (runPhase !== "queued" && runPhase !== "running" && runPhase !== "streaming")
    ) {
      return;
    }
    const generalChatId = activeLocalChatId;
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling) return;
      polling = true;
      void loadGeneralChatView(generalChatId)
        .catch(() => undefined)
        .finally(() => {
          polling = false;
        });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [activeLocalChatId, activeProject, loadGeneralChatView, runPhase]);

  useEffect(() => {
    if (activeProject || !activeLocalChatId || sending || loading || !initialRouteReady) return;
    let pending = false;
    const chat = activeLocalChatId;
    const timer = window.setInterval(() => {
      if (pending || submitPendingRef.current || document.visibilityState !== "visible") return;
      pending = true;
      void loadGeneralChatView(chat)
        .catch(() => undefined)
        .finally(() => {
          pending = false;
        });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [activeProject, activeLocalChatId, sending, loading, initialRouteReady, loadGeneralChatView]);

  const openProject = useCallback(
    async (
      projectId: string,
      view: ProjectView = "chat",
      restoredSurface: WorkspaceSurface = "manager"
    ): Promise<void> => {
      const epoch = ++viewEpochRef.current;
      setPendingProjectId(null);
      setSurface(restoredSurface);
      selectedProjectRef.current = projectId;
      replaceConsoleRoute(projectId, view);
      if (restoredSurface !== "manager") {
        const route = new URL(window.location.href);
        route.searchParams.set("surface", restoredSurface);
        window.history.replaceState(
          window.history.state,
          "",
          `${route.pathname}${route.search}${route.hash}`
        );
      }
      streamRef.current?.close();
      streamRef.current = null;
      setActiveRunId(null);
      setSending(false);
      setRunPhase("idle");
      setProjectView(view);
      setActiveProject(null);
      setMessages([]);
      setActiveLocalChatId(null);
      setChatId(null);
      setDraft("");
      setLastCompletedRoute(null);
      setAutonomyProfile(null);
      setPolicySignals(EMPTY_POLICY_SIGNALS);
      setDemoRuns([]);
      setDemoActionPending(false);
      setError(null);
      setLoading(true);
      try {
        await loadProjectView(projectId);
      } catch (cause) {
        if (epoch !== viewEpochRef.current) return;
        setError(cause instanceof Error ? cause.message : "Не удалось открыть проект");
      } finally {
        if (epoch === viewEpochRef.current) setLoading(false);
      }
    },
    [loadProjectView]
  );

  useEffect(() => {
    if (loading || initialRouteHandledRef.current) return;
    initialRouteHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const imported = params.get("github_import");
    if (imported && /^[a-f0-9-]{36}$/.test(imported)) {
      try {
        const key = `cosmora:github-import:${imported}`;
        const stored = window.sessionStorage.getItem(key);
        if (stored) {
          const material = JSON.parse(stored) as { attachment: ChatAttachment; prompt: string };
          if (
            isValidChatAttachments([material.attachment]) &&
            typeof material.prompt === "string" &&
            material.prompt.length <= 1000
          ) {
            chatAttachments.replace([material.attachment]);
            setDraft(material.prompt);
            setSurface("manager");
            pendingComposerFocusRef.current = true;
          }
          window.sessionStorage.removeItem(key);
        }
        window.history.replaceState(null, "", "/");
      } catch {
        setError("Не удалось открыть файл из GitHub. Прикрепите его к чату отдельно.");
      }
      setInitialRouteReady(true);
      return;
    }
    const projectId = params.get("project");
    if (!projectId) {
      const generalChatId = params.get("chat");
      if (generalChatId) {
        setActiveLocalChatId(generalChatId);
        setLoading(true);
        const epoch = viewEpochRef.current;
        void loadGeneralChatView(generalChatId)
          .catch(() => {
            if (epoch === viewEpochRef.current)
              setError("Не удалось открыть чат. Повторите выбор в истории.");
          })
          .finally(() => {
            if (epoch === viewEpochRef.current) {
              setLoading(false);
              setInitialRouteReady(true);
            }
          });
      } else {
        setInitialRouteReady(true);
      }
      return;
    }
    const requestedView = params.get("view");
    const requestedSurface = params.get("surface");
    void openProject(
      projectId,
      isProjectView(requestedView) ? requestedView : "chat",
      isToolSurface(requestedSurface) ? requestedSurface : "manager"
    ).finally(() => {
      setInitialRouteReady(true);
    });
  }, [loading, openProject]);

  const selectProjectView = (view: ProjectView): void => {
    setProjectView(view);
    if (activeProject) replaceConsoleRoute(activeProject.id, view);
  };

  const handleProjectTabKeyDown = (event: ProjectTabKeyEvent, currentView: ProjectView): void => {
    const currentIndex = PROJECT_VIEW_ORDER.indexOf(currentView);
    const nextIndex = (currentIndex + 1) % PROJECT_VIEW_ORDER.length;
    const previousIndex =
      (currentIndex - 1 + PROJECT_VIEW_ORDER.length) % PROJECT_VIEW_ORDER.length;
    let nextView: ProjectView | null = null;

    if (event.key === "ArrowRight") {
      nextView = PROJECT_VIEW_ORDER[nextIndex] ?? null;
    } else if (event.key === "ArrowLeft") {
      nextView = PROJECT_VIEW_ORDER[previousIndex] ?? null;
    } else if (event.key === "Home") {
      nextView = PROJECT_VIEW_ORDER[0] ?? null;
    } else if (event.key === "End") {
      nextView = PROJECT_VIEW_ORDER[PROJECT_VIEW_ORDER.length - 1] ?? null;
    }

    if (!nextView) return;

    event.preventDefault();
    const tabList = event.currentTarget.parentElement;
    const selector = `button[data-project-view="${nextView}"]`;
    selectProjectView(nextView);
    window.requestAnimationFrame(() => {
      tabList?.querySelector<HTMLButtonElement>(selector)?.focus();
    });
  };

  const refreshProject = useCallback(
    async (projectId: string) => {
      await loadProjectView(projectId);
      await loadProjects();
    },
    [loadProjectView, loadProjects]
  );

  const refreshGeneralChat = useCallback(
    async (generalChatId: string) => {
      await loadGeneralChatView(generalChatId);
      await loadGeneralChats();
    },
    [loadGeneralChatView, loadGeneralChats]
  );

  const followStream = useCallback(
    (accepted: RunStreamTarget): void => {
      const epoch = viewEpochRef.current;
      streamRef.current?.close();
      setActiveRunId(accepted.run_id);
      const streamUrl = safeStreamUrl(accepted.stream_url, "/api/v1/runs/");
      if (!streamUrl) {
        setActiveRunId(null);
        setSending(false);
        setRunPhase("failed");
        setError("Не удалось безопасно открыть поток ответа.");
        return;
      }
      const source = new EventSource(streamUrl);
      streamRef.current = source;
      let assistantId: string | null = null;
      let finished = false;
      const replay = createChatStreamReplay();
      const isCurrent = (): boolean =>
        epoch === viewEpochRef.current && streamRef.current === source;

      source.onopen = () => {
        if (isCurrent()) {
          replay.reopen();
          setError(null);
        }
      };

      const closeSource = (): void => {
        source.close();
        if (streamRef.current === source) streamRef.current = null;
      };

      source.addEventListener("run.started", () => {
        if (!isCurrent()) return;
        setError(null);
        setRunPhase("running");
      });

      source.addEventListener("message.started", (raw) => {
        if (!isCurrent()) return;
        const event = JSON.parse(String(raw.data)) as {
          data: { message_id: string; run_id: string };
        };
        if (event.data.run_id !== accepted.run_id) return;
        assistantId = event.data.message_id;
        setMessages((current) => {
          if (current.some((message) => message.id === assistantId)) return current;
          return [
            ...current,
            messagePlaceholder(
              event.data.message_id,
              accepted.project.id,
              accepted.chat_id,
              event.data.run_id
            )
          ];
        });
      });

      source.addEventListener("message.delta", (raw) => {
        if (!isCurrent()) return;
        const event = JSON.parse(String(raw.data)) as {
          data: { run_id: string; message_id: string; seq: number; delta: string };
        };
        if (event.data.run_id !== accepted.run_id) return;
        const content = replay.accept(event.data.message_id, event.data.seq, event.data.delta);
        if (content === null) return;
        assistantId = event.data.message_id;
        setRunPhase("streaming");
        setMessages((current) =>
          applyLiveDelta(current, accepted.run_id, event.data.message_id, content)
        );
      });

      source.addEventListener("run.completed", (raw) => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "completed" };
        const event = JSON.parse(String(raw.data)) as {
          data: { provider: string; model_resolved: string };
        };
        viewRequestRef.current += 1;
        finished = true;
        closeSource();
        setLastCompletedRoute({
          provider: event.data.provider,
          model: event.data.model_resolved
        });
        setSending(false);
        setActiveRunId(null);
        setRunPhase("completed");
        void refreshProject(accepted.project.id).catch(() => {
          if (assistantId && epoch === viewEpochRef.current) {
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantId ? { ...message, status: "completed" } : message
              )
            );
          }
        });
      });

      source.addEventListener("run.failed", () => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "failed" };
        viewRequestRef.current += 1;
        finished = true;
        closeSource();
        setSending(false);
        setActiveRunId(null);
        setRunPhase("failed");
        setMessages((current) => markLiveTerminal(current, accepted.run_id, "failed"));
        setError("Запуск завершился с ошибкой. Внутренние детали скрыты.");
        void refreshProject(accepted.project.id).catch(() => undefined);
      });

      source.addEventListener("run.cancelled", () => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "cancelled" };
        viewRequestRef.current += 1;
        finished = true;
        closeSource();
        setSending(false);
        setActiveRunId(null);
        setRunPhase("cancelled");
        setMessages((current) => markLiveTerminal(current, accepted.run_id, "cancelled"));
        void refreshProject(accepted.project.id).catch(() => undefined);
      });

      source.onerror = () => {
        if (!isCurrent()) return;
        // EventSource reconnects to this read-only observer; it never resubmits input.
        if (source.readyState === EventSource.CLOSED) closeSource();
        if (!finished) {
          setError("Поток ответа прерван. Проверяю сохранённое состояние запуска на сервере.");
        }
      };
    },
    [refreshProject]
  );

  const followGeneralChatStream = useCallback(
    (accepted: GeneralChatAcceptedResponse): void => {
      const epoch = viewEpochRef.current;
      const chatIdForRun = accepted.chat.id;
      streamRef.current?.close();
      setActiveRunId(accepted.run_id);
      const streamUrl = safeStreamUrl(accepted.stream_url, "/api/v1/chat-runs/");
      if (!streamUrl) {
        setActiveRunId(null);
        setSending(false);
        setRunPhase("failed");
        setError("Не удалось безопасно открыть поток ответа.");
        return;
      }
      const source = new EventSource(streamUrl);
      streamRef.current = source;
      let assistantId: string | null = null;
      const replay = createChatStreamReplay();
      let finished = false;
      const isCurrent = (): boolean =>
        epoch === viewEpochRef.current && streamRef.current === source;
      source.onopen = () => {
        if (isCurrent()) {
          replay.reopen();
          setError(null);
        }
      };
      const closeSource = (): void => {
        source.close();
        if (streamRef.current === source) streamRef.current = null;
      };
      source.addEventListener("run.progress", (raw) => {
        if (!isCurrent()) return;
        const next = parseLiveProgress(String(raw.data), accepted.run_id);
        if (next)
          setLiveProgress((current) =>
            current.at(-1)?.runId !== next.runId
              ? [next]
              : current.at(-1)!.sequence >= next.sequence
                ? current
                : [...current.slice(-49), next]
          );
      });
      const updateMessages = (
        updater: (messages: LocalChatMessage[]) => LocalChatMessage[]
      ): void => {
        setLocalChats((current) =>
          current.map((chat) =>
            chat.id === chatIdForRun ? { ...chat, messages: updater(chat.messages) } : chat
          )
        );
      };

      source.addEventListener("run.started", () => {
        if (!isCurrent()) return;
        setError(null);
        setRunPhase("running");
      });
      source.addEventListener("message.started", (raw) => {
        if (!isCurrent()) return;
        const event = JSON.parse(String(raw.data)) as {
          data: { message_id: string; run_id: string };
        };
        if (event.data.run_id !== accepted.run_id) return;
        assistantId = event.data.message_id;
        updateMessages((current) =>
          current.some((message) => message.id === event.data.message_id)
            ? current
            : [
                ...current,
                generalMessagePlaceholder(event.data.message_id, chatIdForRun, event.data.run_id)
              ]
        );
      });
      source.addEventListener("message.delta", (raw) => {
        if (!isCurrent()) return;
        const event = JSON.parse(String(raw.data)) as {
          data: { run_id: string; message_id: string; seq: number; delta: string };
        };
        if (event.data.run_id !== accepted.run_id) return;
        const content = replay.accept(event.data.message_id, event.data.seq, event.data.delta);
        if (content === null) return;
        assistantId = event.data.message_id;
        setRunPhase("streaming");
        updateMessages((current) =>
          applyLiveDelta(current, accepted.run_id, event.data.message_id, content)
        );
      });
      source.addEventListener("run.completed", (raw) => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "completed" };
        viewRequestRef.current += 1;
        const event = JSON.parse(String(raw.data)) as {
          data: { provider: string; model_resolved: string };
        };
        finished = true;
        closeSource();
        setLastCompletedRoute({
          provider: event.data.provider,
          model: event.data.model_resolved
        });
        setSending(false);
        setActiveRunId(null);
        setRunPhase("completed");
        void refreshGeneralChat(chatIdForRun).catch(() => {
          if (!assistantId || epoch !== viewEpochRef.current) return;
          updateMessages((current) =>
            current.map((message) =>
              message.id === assistantId ? { ...message, status: "completed" } : message
            )
          );
        });
      });
      source.addEventListener("run.failed", (raw) => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "failed" };
        const failure = JSON.parse(String(raw.data)) as { data: { error_code: string } };
        viewRequestRef.current += 1;
        finished = true;
        closeSource();
        setSending(false);
        setActiveRunId(null);
        setRunPhase("failed");
        updateMessages((current) => markLiveTerminal(current, accepted.run_id, "failed"));
        const code = failure.data.error_code;
        if (code === "USAGE_LIMIT_EXCEEDED") {
          // The quota is a cumulative owner setting without a reset period.
          // Report the real counted numbers from the existing usage endpoint,
          // point at the breakdown, and never invent a renewal date.
          setError("Лимит токенов достигнут. Запрос сохранён в истории чата.");
          void api<{
            summary: { total_counted_tokens: number; max_total_tokens: number | null };
          }>("/api/v1/personal-settings/usage")
            .then((usage) => {
              const used = usage.summary.total_counted_tokens;
              const limit = usage.summary.max_total_tokens;
              const counted =
                limit === null
                  ? `Учтено ${used.toLocaleString("ru-RU")} токенов.`
                  : `Учтено ${used.toLocaleString("ru-RU")} из ${limit.toLocaleString("ru-RU")} токенов.`;
              setError(
                `Лимит токенов достигнут. Запрос сохранён в истории чата. ${counted} Разбивка по запросам — в личных настройках, раздел «Использование». Период обновления лимита не задан.`
              );
            })
            .catch(() => {
              /* Keep the honest fallback above when usage is unavailable. */
            });
        } else {
          setError(
            code === "RELAY_UNAVAILABLE"
              ? "Перевод не выполнен. Запрос не отправлен без English Relay. Можно выключить перевод и отправить исходный запрос вручную."
              : (chatActionFailure(code) ?? "Ответ завершился с ошибкой. Внутренние детали скрыты.")
          );
        }
        void refreshGeneralChat(chatIdForRun).catch(() => undefined);
      });
      source.addEventListener("run.cancelled", () => {
        if (!isCurrent()) return;
        terminalRunRef.current = { runId: accepted.run_id, phase: "cancelled" };
        viewRequestRef.current += 1;
        finished = true;
        closeSource();
        setSending(false);
        setActiveRunId(null);
        setRunPhase("cancelled");
        updateMessages((current) => markLiveTerminal(current, accepted.run_id, "cancelled"));
        void refreshGeneralChat(chatIdForRun).catch(() => undefined);
      });
      source.onerror = () => {
        if (!isCurrent()) return;
        if (source.readyState === EventSource.CLOSED) closeSource();
        if (!finished) {
          setError("Поток ответа прерван. Проверяю сохранённое состояние на сервере.");
        }
      };
    },
    [refreshGeneralChat]
  );

  useEffect(() => {
    if (!activeProject || !chatId || !activeRunId || streamRef.current) return;
    followStream({
      project: activeProject,
      chat_id: chatId,
      run_id: activeRunId,
      stream_url: `/api/v1/runs/${encodeURIComponent(activeRunId)}/events`
    });
  }, [activeProject, activeRunId, chatId, followStream]);

  useEffect(() => {
    if (activeProject || !activeLocalChat || !activeRunId || streamRef.current) return;
    followGeneralChatStream({
      chat: activeLocalChat,
      user_message:
        [...activeLocalChat.messages]
          .reverse()
          .find((message) => message.run_id === activeRunId && message.role === "user") ??
        activeLocalChat.messages[activeLocalChat.messages.length - 1]!,
      run_id: activeRunId,
      stream_url: `/api/v1/chat-runs/${encodeURIComponent(activeRunId)}/events`
    });
  }, [activeLocalChat, activeProject, activeRunId, followGeneralChatStream]);

  const cancelRun = async (): Promise<void> => {
    if (!activeRunId || (!activeProject && !activeLocalChatId)) return;
    const epoch = viewEpochRef.current;
    setError(null);
    try {
      const url = activeProject
        ? `/api/v1/runs/${activeRunId}/cancel`
        : `/api/v1/chat-runs/${activeRunId}/cancel`;
      await api<CancelledRun>(url, { method: "POST" });
    } catch (cause) {
      if (epoch !== viewEpochRef.current) return;
      setError(cause instanceof Error ? cause.message : "Не удалось остановить запуск");
      return;
    }
    if (epoch !== viewEpochRef.current) return;
    terminalRunRef.current = { runId: activeRunId, phase: "cancelled" };
    viewRequestRef.current += 1;
    streamRef.current?.close();
    streamRef.current = null;
    setSending(false);
    setActiveRunId(null);
    setRunPhase("cancelled");
    const refresh = activeProject
      ? refreshProject(activeProject.id)
      : refreshGeneralChat(activeLocalChatId as string);
    await refresh.catch(() => {
      if (epoch === viewEpochRef.current) {
        setError("Запуск остановлен. Не удалось обновить историю.");
      }
    });
  };

  const recoverableMessage = activeProject
    ? recoverableRunDraft(messages, terminalRunRef.current)
    : recoverableRunDraft(localChatMessages, terminalRunRef.current);
  const canRestoreRunDraft = Boolean(
    recoverableMessage &&
    !draft.length &&
    !chatAttachments.files.length &&
    !chatAttachments.reading &&
    !sending &&
    !loading &&
    initialRouteReady &&
    draftStorageReadyKey === attachmentScope
  );
  const restoreAtAnswer =
    canRestoreRunDraft && !activeProject && chatMode === "kosmora" && recoverableMessage?.run_id
      ? localChatMessages.find(
          (m) =>
            m.role === "assistant" &&
            m.run_id === recoverableMessage.run_id &&
            (m.status === "failed" || m.status === "cancelled")
        )?.id
      : undefined;
  const demoSource = latestDemoSource(messages);
  const latestDemoRun = demoRuns[0] ?? null;

  const prepareManagerDemo = async (): Promise<void> => {
    if (!activeProject || !demoSource?.run_id) return;
    const epoch = viewEpochRef.current;
    setDemoActionPending(true);
    setError(null);
    try {
      const created = await api<DemoManagerRun>(
        `/api/v1/projects/${encodeURIComponent(activeProject.id)}/manager-demo-runs`,
        {
          method: "POST",
          body: JSON.stringify({ source_run_id: demoSource.run_id, owner_goal: demoSource.content })
        }
      );
      if (epoch !== viewEpochRef.current) return;
      setDemoRuns((current) => [
        created,
        ...current.filter((run) => run.demo_run_id !== created.demo_run_id)
      ]);
    } catch (cause) {
      if (epoch === viewEpochRef.current) {
        setError(cause instanceof Error ? cause.message : "Не удалось подготовить Manager plan");
      }
    } finally {
      if (epoch === viewEpochRef.current) setDemoActionPending(false);
    }
  };

  const executeManagerDemo = async (): Promise<void> => {
    if (!activeProject || !latestDemoRun) return;
    const epoch = viewEpochRef.current;
    setDemoActionPending(true);
    setError(null);
    try {
      const completed = await api<DemoManagerRun>(
        `/api/v1/projects/${encodeURIComponent(activeProject.id)}/manager-demo-runs/${encodeURIComponent(
          latestDemoRun.demo_run_id
        )}/execute`,
        { method: "POST" }
      );
      if (epoch !== viewEpochRef.current) return;
      setDemoRuns((current) =>
        current.map((run) => (run.demo_run_id === completed.demo_run_id ? completed : run))
      );
    } catch (cause) {
      if (epoch === viewEpochRef.current) {
        setError(cause instanceof Error ? cause.message : "Не удалось запустить demo workflow");
      }
    } finally {
      if (epoch === viewEpochRef.current) setDemoActionPending(false);
    }
  };

  const cancelManagerDemo = async (): Promise<void> => {
    if (!activeProject || !latestDemoRun) return;
    const epoch = viewEpochRef.current;
    setDemoActionPending(true);
    setError(null);
    try {
      const cancelled = await api<DemoManagerRun>(
        `/api/v1/projects/${encodeURIComponent(activeProject.id)}/manager-demo-runs/${encodeURIComponent(
          latestDemoRun.demo_run_id
        )}/cancel`,
        { method: "POST" }
      );
      if (epoch !== viewEpochRef.current) return;
      setDemoRuns((current) =>
        current.map((run) => (run.demo_run_id === cancelled.demo_run_id ? cancelled : run))
      );
    } catch (cause) {
      if (epoch === viewEpochRef.current) {
        setError(cause instanceof Error ? cause.message : "Не удалось остановить demo workflow");
      }
    } finally {
      if (epoch === viewEpochRef.current) setDemoActionPending(false);
    }
  };

  const restoreRunDraft = (): void => {
    if (
      !canRestoreRunDraft ||
      !recoverableMessage ||
      viewEpochRef.current !== draftEpoch ||
      submitPendingRef.current ||
      latestDraftRef.current.text.length ||
      chatAttachments.snapshotFiles().length ||
      chatAttachments.snapshotReading()
    )
      return;
    setDraft(recoverableMessage.content);
    if (!activeProject) {
      const source = localChatMessages.find((message) => message.id === recoverableMessage.id);
      if (source)
        updateDraftActions(composerDraftKey, {
          web_search: source.web_search ?? false,
          text_action: source.text_action ?? null
        });
    }
    chatAttachments.replace(recoverableMessage.attachments ?? []);
    setError(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };

  const submit = async (
    event?: FormEvent,
    voiceContent?: string,
    searchMessage?: string
  ): Promise<void> => {
    event?.preventDefault();
    const recoverableDraft = searchMessage ?? voiceContent ?? latestDraftRef.current.text;
    const content = recoverableDraft.trim();
    const queueing =
      sending &&
      Boolean(activeLocalChatId || activeProject) &&
      searchMessage === undefined &&
      voiceContent === undefined;
    if (
      !content ||
      (searchMessage !== undefined && (activeProject || !activeLocalChatId)) ||
      (sending && !queueing) ||
      loading ||
      !initialRouteReady ||
      draftStorageReadyKey !== attachmentScope ||
      chatAttachments.snapshotReading() ||
      submitPendingRef.current ||
      executionGate !== "clear"
    )
      return;
    if (voiceContent !== undefined) {
      if (latestDraftRef.current.text.trim() || chatAttachments.snapshotFiles().length) return;
      setDraft(recoverableDraft);
    }
    const submitted = { ...latestDraftRef.current, files: chatAttachments.snapshotFiles() };
    submitPendingRef.current = true;
    const submittedEpoch = viewEpochRef.current;
    saveBrowserDraft();
    const nativeDraft = desktopDraftBridge(window);
    const nativeScope = nativeDraftScope(composerDraftKey);
    if (voiceContent !== undefined && nativeDraft && nativeScope)
      void nativeDraft.save(nativeScope, recoverableDraft).catch(() => undefined);
    let stored: ReturnType<typeof captureComposerDraft> | null = null;
    try {
      if (!desktopDraftBridge(window) && browserDraftKey)
        stored = captureComposerDraft(window.localStorage, browserDraftKey);
    } catch {
      /* Unavailable storage must not block sending. */
    }
    const acknowledgeDraft = (): boolean => {
      acceptedDraftRef.current = { key: composerDraftKey, ...submitted };
      const changed =
        submittedEpoch === viewEpochRef.current &&
        (submitted.revision !== latestDraftRef.current.revision ||
          submitted.files !== chatAttachments.snapshotFiles());
      const native = desktopDraftBridge(window);
      const scope = nativeDraftScope(composerDraftKey);
      if (changed) {
        if (native && scope)
          void native.save(scope, latestDraftRef.current.text).catch(() => undefined);
        else saveBrowserDraft();
        return false;
      }
      if (native && scope) void native.clear(scope).catch(() => undefined);
      try {
        if (stored && browserDraftKey)
          return clearComposerDraftIfUnchanged(window.localStorage, browserDraftKey, stored);
      } catch {
        /* Acceptance is authoritative when storage is unavailable. */
      }
      return true;
    };
    const restoreRejectedDraft = () => {
      if (
        submitted.revision === latestDraftRef.current.revision &&
        latestDraftRef.current.text !== recoverableDraft
      )
        setDraft(recoverableDraft);
      const scope = nativeDraftScope(composerDraftKey);
      if (scope)
        void desktopDraftBridge(window)
          ?.save(scope, latestDraftRef.current.text)
          .catch(() => undefined);
    };
    const postChatMessage = async <T,>(path: string, body: object): Promise<T> => {
      const payload = JSON.stringify(body);
      const previous = pendingChatSendRef.current;
      const key = await chatSendRetryKey(path, payload);
      if (submittedEpoch !== viewEpochRef.current) throw Error("Чат изменился");
      const id =
        (previous?.path === path && previous.payload === payload ? previous.id : undefined) ??
        (key ? readChatSendRetry(key) : undefined) ??
        clientId();
      pendingChatSendRef.current = { path, payload, id };
      if (key) saveChatSendRetry(key, id);
      let accepted: T;
      try {
        accepted = await api<T>(path, {
          method: "POST",
          body: JSON.stringify({ ...body, client_message_id: id })
        });
      } catch (cause) {
        // Never repeat a POST silently. Ask the server whether it committed this ID;
        // a missing receipt does not prove an in-flight POST will never commit.
        const receipt = chatSendReceiptUrl(path, id);
        if (
          !receipt ||
          submittedEpoch !== viewEpochRef.current ||
          (cause instanceof ConsoleApiError && cause.status < 500)
        )
          throw cause;
        try {
          accepted = await api<T>(receipt, {
            cache: "no-store",
            signal: AbortSignal.timeout(3000)
          });
        } catch {
          throw cause;
        }
      }
      pendingChatSendRef.current = null;
      if (key) clearChatSendRetry(key.scope, id);
      return accepted;
    };
    try {
      if (!activeProject) {
        const assessment = assessTaskComplexity(content);
        const epoch = viewEpochRef.current;
        if (!queueing) {
          setSending(true);
          setRunPhase("queued");
          setLastCompletedRoute(null);
        }
        setError(null);
        try {
          const path = activeLocalChatId
            ? `/api/v1/chats/${encodeURIComponent(activeLocalChatId)}/messages`
            : "/api/v1/chats";
          const actions =
            searchMessage === undefined ? composerActions : { web_search: true, text_action: null };
          const body = {
            ...(activeLocalChatId ? { content } : { initial_message: content, mode: chatMode }),
            attachments: searchMessage === undefined ? submitted.files : [],
            ...(!activeLocalChatId && pendingProjectId ? { project_id: pendingProjectId } : {}),
            ...(actions.web_search ? { web_search: true } : {}),
            ...(actions.text_action ? { text_action: actions.text_action } : {}),
            ...(searchMessage === undefined && voiceContent === undefined && tools.selected.length
              ? {
                  task_skills: tools.selected.map((s) => ({
                    skill_id: s.id,
                    version: s.current_version
                  }))
                }
              : {}),
            ...(queueing ? { enqueue: true } : {})
          };
          const accepted = await postChatMessage<GeneralChatAcceptedResponse>(path, body);
          const clearedDraft = searchMessage === undefined && acknowledgeDraft();
          if (clearedDraft)
            updateDraftActions(composerDraftKey, DEFAULT_COMPOSER_ACTIONS, composerActions);
          if (epoch !== viewEpochRef.current) {
            void loadGeneralChats().catch(() => undefined);
            return;
          }
          if (searchMessage === undefined && voiceContent === undefined)
            tools.accepted(
              accepted.chat.id,
              accepted.run_id,
              content,
              !submitted.files.length && !actions.web_search && !actions.text_action
            );
          if (!activeLocalChatId && pendingProjectId) setPendingProjectId(null);
          if (clearedDraft) {
            chatAttachments.replace([]);
            setDraft("");
          }
          viewRequestRef.current += 1;
          const materials = [
            ...localChatMessages
              .filter((message) => message.role === "user")
              .flatMap((message) => message.attachments ?? []),
            ...chatAttachments.files
          ];
          const proposal =
            !actions.web_search &&
            !actions.text_action &&
            assessment.requiresProject &&
            isValidChatAttachments(materials)
              ? { content, assessment, attachments: materials, historyCount: 0 as const }
              : null;
          setLocalChats((current) => {
            const existing = current.find((chat) => chat.id === accepted.chat.id);
            const updated: LocalChatSession = {
              ...accepted.chat,
              last_message_preview: content.slice(0, 240),
              messages: [
                ...(existing?.messages ?? []).filter(
                  (message) => message.id !== accepted.user_message.id
                ),
                accepted.user_message
              ],
              projectProposal: proposal
            };
            return [updated, ...current.filter((chat) => chat.id !== accepted.chat.id)];
          });
          setActiveLocalChatId(accepted.chat.id);
          replaceConsoleRoute(null, "chat", accepted.chat.id);
          if (queueing) {
            void refreshGeneralChat(accepted.chat.id).catch(() => undefined);
          } else followGeneralChatStream(accepted);
          void loadGeneralChats().catch(() => {
            if (epoch === viewEpochRef.current) {
              setError("Сообщение принято. Не удалось обновить список чатов.");
            }
          });
        } catch (cause) {
          if (epoch !== viewEpochRef.current) return;
          if (searchMessage === undefined) restoreRejectedDraft();
          if (!queueing) {
            setSending(false);
            setRunPhase("failed");
          }
          setError(
            `${cause instanceof Error ? cause.message : "Не удалось подтвердить отправку"} ` +
              "Если соединение прервалось и результат запроса неизвестен, повторите отправку здесь с тем же текстом и вложениями."
          );
        }
        return;
      }

      const epoch = viewEpochRef.current;

      if (!queueing) {
        setSending(true);
        selectProjectView("chat");
        setRunPhase("queued");
        setLastCompletedRoute(null);
      }
      setError(null);
      try {
        const accepted = await postChatMessage<AcceptedResponse>(
          `/api/v1/projects/${encodeURIComponent(activeProject.id)}/messages`,
          { content, attachments: submitted.files, ...(queueing ? { enqueue: true } : {}) }
        );

        const clearedDraft = acknowledgeDraft();
        if (epoch !== viewEpochRef.current) {
          void loadProjects().catch(() => undefined);
          return;
        }
        selectedProjectRef.current = accepted.project.id;
        if (clearedDraft) {
          chatAttachments.replace([]);
          setDraft("");
        }
        replaceConsoleRoute(accepted.project.id, "chat");
        // Invalidate snapshots fetched before server acceptance of this run.
        viewRequestRef.current += 1;
        setActiveProject(accepted.project);
        setChatId(accepted.chat_id);
        setMessages((current) =>
          current.some((message) => message.id === accepted.user_message.id)
            ? current
            : [...current, accepted.user_message]
        );
        setPolicySignals(EMPTY_POLICY_SIGNALS);
        void api<{ profile: AutonomyProfile }>(
          `/api/v1/projects/${encodeURIComponent(accepted.project.id)}/autonomy-profile`
        )
          .then((response) => {
            if (epoch === viewEpochRef.current) setAutonomyProfile(response.profile);
          })
          .catch(() => {
            if (epoch === viewEpochRef.current) setAutonomyProfile(null);
          });
        if (queueing) void refreshProject(accepted.project.id).catch(() => undefined);
        else followStream(accepted);
        void loadProjects().catch(() => {
          if (epoch === viewEpochRef.current)
            setError("Запуск принят. Не удалось обновить список проектов.");
        });
      } catch (cause) {
        if (epoch !== viewEpochRef.current) return;
        restoreRejectedDraft();
        if (!queueing) {
          setSending(false);
          setRunPhase("failed");
        }
        setError(
          `${cause instanceof Error ? cause.message : "Не удалось подтвердить отправку"} ` +
            "Если соединение прервалось и результат запроса неизвестен, повторите отправку здесь с тем же текстом и вложениями."
        );
      }
    } finally {
      submitPendingRef.current = false;
    }
  };

  const promoteToProject = async (): Promise<void> => {
    if (executionGate !== "clear") return;
    if (!projectProposal || !activeLocalChatId || loading || projectPromotionPendingRef.current)
      return;
    projectPromotionPendingRef.current = true;
    const content = projectProposal.content;
    const sourceChatId = activeLocalChatId;
    const historyExcerpt =
      projectProposal.historyCount === 0
        ? undefined
        : localChatMessages
            .filter((message) => message.role === "user" || message.role === "assistant")
            .slice(0, -1)
            .slice(-projectProposal.historyCount)
            .map((message) => ({
              role: message.role,
              content: message.content.slice(0, 12_000),
              created_at: message.created_at
            }))
            .filter((item) => item.content.trim().length > 0);
    let epoch = viewEpochRef.current;
    setSending(true);
    setRunPhase("queued");
    setError(null);
    setLastCompletedRoute(null);
    try {
      const accepted = await api<AcceptedResponse>("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({
          initial_message: content,
          client_message_id: clientId(),
          attachments: projectProposal.attachments ?? [],
          ...(historyExcerpt?.length ? { history_excerpt: historyExcerpt } : {})
        })
      });
      if (epoch !== viewEpochRef.current) {
        void loadProjects().catch(() => undefined);
        return;
      }
      // Promotion changes the active view. Ignore pending reads from the source chat.
      epoch = ++viewEpochRef.current;
      setSending(true);
      setRunPhase("queued");
      setLastCompletedRoute(null);
      selectedProjectRef.current = accepted.project.id;
      replaceConsoleRoute(accepted.project.id, "chat");
      viewRequestRef.current += 1;
      setSurface("manager");
      setProjectView("chat");
      setActiveProject(accepted.project);
      setChatId(accepted.chat_id);
      setMessages([accepted.user_message]);
      setLocalChats((current) =>
        current.map((chat) =>
          chat.id === sourceChatId ? { ...chat, projectProposal: null } : chat
        )
      );
      setActiveLocalChatId(null);
      setPolicySignals(EMPTY_POLICY_SIGNALS);
      void api<{ profile: AutonomyProfile }>(
        `/api/v1/projects/${encodeURIComponent(accepted.project.id)}/autonomy-profile`
      )
        .then((response) => {
          if (epoch === viewEpochRef.current) setAutonomyProfile(response.profile);
        })
        .catch(() => {
          if (epoch === viewEpochRef.current) setAutonomyProfile(null);
        });
      followStream(accepted);
      void loadProjects().catch(() => {
        if (epoch === viewEpochRef.current) {
          setError("Проект создан. Не удалось обновить список проектов.");
        }
      });
    } catch (cause) {
      if (epoch !== viewEpochRef.current) return;
      setSending(false);
      setRunPhase("failed");
      setError(cause instanceof Error ? cause.message : "Не удалось создать проект");
    } finally {
      projectPromotionPendingRef.current = false;
    }
  };

  const resetToLocalChat = (chatId: string | null, rotate = false): void => {
    setPendingProjectId(null);
    pendingComposeRef.current = null;
    if (chatId === null) {
      if (pendingChatSendRef.current?.path === "/api/v1/chats") pendingChatSendRef.current = null;
      clearNewChatRetry();
      updateDraftActions(composerDraftStorageKey(null, null), DEFAULT_COMPOSER_ACTIONS);
    }
    viewEpochRef.current += 1;
    // An explicit navigation replaces a still-pending initial route selection.
    setInitialRouteReady(true);
    selectedProjectRef.current = null;
    streamRef.current?.close();
    streamRef.current = null;
    setActiveProject(null);
    setChatId(null);
    setMessages([]);
    setActiveLocalChatId(chatId);
    setAutonomyProfile(null);
    setPolicySignals(EMPTY_POLICY_SIGNALS);
    setDemoRuns([]);
    setDemoActionPending(false);
    setDraft("");
    setSending(false);
    setActiveRunId(null);
    setLastCompletedRoute(null);
    setRunPhase("idle");
    setProjectView("chat");
    setSurface("manager");
    setError(null);
    setLoading(false);
    if (rotate) rotateGreeting();
    replaceConsoleRoute(null, "chat", chatId);
  };

  const newChat = (): void => {
    // Explicitly starting afresh from the unnamed composer discards that draft.
    // Named chats/projects retain their own draft when navigating away.
    if (!pendingProjectId && !activeProject && !selectedProjectRef.current && !activeLocalChatId) {
      const scope = nativeDraftScope(composerDraftKey);
      if (scope)
        void desktopDraftBridge(window)
          ?.clear(scope)
          .catch(() => undefined);
      try {
        if (browserDraftKey) clearComposerDraft(window.localStorage, browserDraftKey);
      } catch {
        /* Still clear the current view. */
      }
    }
    if (codeSpace) setChatMode("coscode");
    resetToLocalChat(null, true);
  };

  const openLocalChat = async (chatId: string): Promise<void> => {
    if (!localChats.some((chat) => chat.id === chatId)) return;
    const openingMode = localChats.find((chat) => chat.id === chatId)?.mode ?? "kosmora";
    setChatMode(openingMode);
    if (openingMode !== "work") setCodeSpace(openingMode === "coscode");
    // Closing a media tool for the current conversation is not a change of
    // draft scope. Keep the live composer, attachments and stream intact.
    if (
      (surface === "images" || surface === "video") &&
      activeLocalChatId === chatId &&
      !activeProject &&
      !pendingProjectId &&
      !selectedProjectRef.current
    ) {
      setSurface("manager");
      replaceConsoleRoute(null, "chat", chatId);
      return;
    }
    resetToLocalChat(chatId);
    const epoch = viewEpochRef.current;
    setLoading(true);
    try {
      await loadGeneralChatView(chatId);
    } catch (cause) {
      if (epoch === viewEpochRef.current) {
        setError(cause instanceof Error ? cause.message : "Не удалось открыть чат");
      }
    } finally {
      if (epoch === viewEpochRef.current) setLoading(false);
    }
  };

  const openChatBranch = async (
    id: string,
    accepted?: GeneralChatAcceptedResponse
  ): Promise<void> => {
    setBranchSelection(null);
    resetToLocalChat(id);
    const epoch = viewEpochRef.current;
    setLoading(true);
    try {
      await loadGeneralChats();
      if (epoch !== viewEpochRef.current) return;
      await loadGeneralChatView(id);
      if (epoch === viewEpochRef.current && accepted) {
        setSending(true);
        setRunPhase("queued");
        followGeneralChatStream(accepted);
      }
    } catch {
      if (epoch === viewEpochRef.current)
        setError("Не удалось открыть сохранённую переписку. Выберите её в истории.");
    } finally {
      if (epoch === viewEpochRef.current) setLoading(false);
    }
  };

  const dismissProjectProposal = (): void => {
    if (!activeLocalChatId) return;
    setLocalChats((current) =>
      current.map((chat) =>
        chat.id === activeLocalChatId ? { ...chat, projectProposal: null } : chat
      )
    );
  };

  const controlCenterHref = activeProject
    ? `/control-center?project=${encodeURIComponent(activeProject.id)}`
    : "/control-center";
  const agentStudioHref = activeProject
    ? `/agent-studio?project=${encodeURIComponent(activeProject.id)}`
    : "/agent-studio";

  const selectSurface = (nextSurface: WorkspaceSurface): void => {
    setTablesFirst(false);
    if (["manager", "work", "code"].includes(nextSurface)) {
      const nextMode: ChatMode =
        nextSurface === "code" ? "coscode" : nextSurface === "work" ? "work" : "kosmora";
      if ((nextMode !== chatMode || surface !== "manager") && (activeLocalChatId || activeProject))
        resetToLocalChat(null);
      setChatMode(nextMode);
      setCodeSpace(nextMode === "coscode");
      setSurface("manager");
      const route = new URL(window.location.href);
      route.searchParams.delete("surface");
      route.searchParams.delete("deck");
      route.searchParams.delete("team");
      route.searchParams.set("mode", nextMode);
      route.searchParams.set("space", nextMode === "coscode" ? "coscode" : "kosmora");
      window.history.replaceState(window.history.state, "", route.pathname + route.search);
      return;
    }
    setCodeSpace(false);
    setSurface(nextSurface);
    if (nextSurface === "manager") {
      replaceConsoleRoute(
        activeProject?.id ?? selectedProjectRef.current,
        projectView,
        activeLocalChatId
      );
      return;
    }
    const route = new URL(window.location.href);
    route.searchParams.delete("mode");
    route.searchParams.delete("space");
    if (nextSurface !== "presentations") route.searchParams.delete("deck");
    route.searchParams.set("surface", nextSurface);
    window.history.replaceState(
      window.history.state,
      "",
      `${route.pathname}${route.search}${route.hash}`
    );
  };

  return (
    <div
      className={`app-shell product-shell${preferences.compact ? " compact-navigation" : ""}${preferences.largeText ? " large-text" : ""}`}
      style={
        { "--sidebar-width": `${sidebarWidth.preview ?? sidebarWidth.width}px` } as CSSProperties
      }
      data-sidebar-collapsed={folded || undefined}
    >
      <button
        type="button"
        className="sidebar-collapse-toggle"
        hidden={!folded}
        ref={unfold}
        aria-label="Развернуть боковую панель"
        title="Развернуть боковую панель"
        aria-expanded={false}
        onClick={togglePanel}
      >
        <FoldIcon />{" "}
      </button>
      <SidebarResize
        width={sidebarWidth.width}
        onChange={sidebarWidth.setWidth}
        collapsed={sidebarCollapse.collapsed}
        onToggle={sidebarCollapse.toggle}
        onPreview={sidebarWidth.setPreview}
      />
      <aside className="sidebar" data-space={codeSpace ? "coscode" : "kosmora"} inert={folded}>
        <div className="rail-head">
          <WorkspaceModeMenu
            surface={
              surface === "manager"
                ? codeSpace
                  ? "code"
                  : chatMode === "work"
                    ? "work"
                    : "manager"
                : surface
            }
            onNavigate={selectSurface}
          />

          <button
            type="button"
            className="rail-fold"
            aria-label="Свернуть боковую панель"
            title="Свернуть боковую панель"
            aria-expanded={true}
            ref={fold}
            onClick={togglePanel}
          >
            <FoldIcon />
          </button>
        </div>
        <div className="rail-stars">
          <button
            type="button"
            className="k-stars"
            aria-label="Stars"
            aria-current={surface === "multi-agent" ? "page" : undefined}
            onClick={() => selectSurface("multi-agent")}
          >
            <Companion />
            Stars
          </button>
          <ChatOrder {...sort} />
          <button
            type="button"
            ref={searchTrigger}
            className="rail-search"
            title="Поиск"
            aria-label={codeSpace ? "Найти сессию или проект" : "Найти чат или проект"}
            aria-expanded={searchVisible}
            onClick={toggleSearch}
          >
            <WorkspaceIcon name="search" />
          </button>
        </div>
        {searchVisible && (
          <div className="navigation-search">
            <WorkspaceIcon name="search" />
            <input
              ref={navigationSearchRef}
              autoFocus
              aria-label={codeSpace ? "Поиск сессий и проектов Koscode" : "Поиск чатов и проектов"}
              placeholder={codeSpace ? "Поиск сессий и проектов Koscode" : "Поиск чатов и проектов"}
              value={navigationQuery}
              onChange={(event) => {
                setNavigationQuery(event.target.value);
                if (event.target.value.trim()) {
                  setChatsExpanded(true);
                  setProjectsExpanded(true);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleSearch();
                }
              }}
            />
            {navigationQuery && (
              <button
                type="button"
                aria-label="Очистить поиск"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  navigationSearchRef.current?.focus({ preventScroll: true });
                  setNavigationQuery("");
                }}
              >
                <WorkspaceIcon name="close" />
              </button>
            )}
          </div>
        )}
        {codeSpace ? (
          <KoscodeNavigation
            externalQuery={navigationQuery}
            projects={projects}
            sessions={pinsFirst(spaceChats, pins.chats).map((chat) => ({
              id: chat.id,
              title: chat.title,
              projectId: chat.project_id ?? null,
              mode: chat.mode ?? "coscode",
              pinned: pins.chats.includes(chat.id)
            }))}
            selectedProjectId={activeLocalChat?.project_id ?? activeProject?.id ?? pendingProjectId}
            selectedSessionId={activeLocalChatId}
            onNewSession={(projectId) => {
              newChat();
              if (projectId) setPendingProjectId(projectId);
            }}
            onCreateProject={() => setCreateProjectOpen(true)}
            onSelectSession={(id) => void openLocalChat(id)}
            renderSessionMenu={(session) => (
              <ChatItemMenu
                id={session.id}
                title={session.title}
                pinned={pins.chats.includes(session.id)}
                disabled={!pinsHydrated || (sending && activeLocalChatId === session.id)}
                projectId={session.projectId}
                projects={projects}
                onPin={() => changePin("chats", session.id)}
                onOpen={() => void openLocalChat(session.id)}
                onRename={(title) =>
                  setLocalChats((current) =>
                    current.map((item) => (item.id === session.id ? { ...item, title } : item))
                  )
                }
                onMove={(projectId) =>
                  setLocalChats((current) =>
                    current.map((item) =>
                      item.id === session.id ? { ...item, project_id: projectId } : item
                    )
                  )
                }
                onDelete={() => {
                  setLocalChats((current) => current.filter((item) => item.id !== session.id));
                  if (activeLocalChatId === session.id) newChat();
                }}
              />
            )}
          />
        ) : (
          <>
            <button className="new-project" onClick={newChat}>
              <span>
                <ToolIcon kind="new-chat" />
              </span>
              <span className="new-chat-label">Новый чат</span>
            </button>

            <nav className="navigation" aria-label="Основная навигация">
              <div className="sidebar-tools" aria-label="Рабочие области">
                {TOOL_ITEMS.filter(
                  (item) =>
                    ![
                      "work",
                      "code",
                      "studio",
                      "files",
                      "images",
                      "video",
                      "sound",
                      "music",
                      "settings",
                      "apps",
                      "features",
                      "multi-agent",
                      "research",
                      "presentations",
                      "sites",
                      "games",
                      "skills"
                    ].includes(item.id)
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={surface === item.id ? "sidebar-tool active" : "sidebar-tool"}
                    aria-current={surface === item.id ? "page" : undefined}
                    onClick={() => selectSurface(item.id)}
                  >
                    <ToolIcon kind={item.id} />
                    <span>{item.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className={surface === "apps" ? "sidebar-tool active" : "sidebar-tool"}
                  aria-current={surface === "apps" ? "page" : undefined}
                  onClick={() => selectSurface("apps")}
                >
                  <ToolIcon kind="apps" />
                  <span>Интеграции</span>
                </button>
                <button
                  type="button"
                  className={surface === "features" ? "sidebar-tool active" : "sidebar-tool"}
                  aria-current={surface === "features" ? "page" : undefined}
                  onClick={() => selectSurface("features")}
                >
                  <ToolIcon kind="features" />
                  <span>Возможности</span>
                </button>
              </div>
              <section className="sidebar-section">
                <button
                  type="button"
                  className="projects-heading sidebar-section-toggle"
                  aria-expanded={projectsExpanded}
                  aria-controls="sidebar-project-list"
                  onClick={() => setProjectsExpanded((current) => !current)}
                >
                  <ToolIcon kind="projects" />
                  <span>Проекты</span>
                  <small>{projects.length}</small>
                  <span className="section-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
                {projectsExpanded && (
                  <div className="project-list" id="sidebar-project-list">
                    <button
                      type="button"
                      className="sidebar-create-project"
                      onClick={() => setCreateProjectOpen(true)}
                    >
                      <WorkspaceIcon name="paintbrush" />
                      Создать проект
                    </button>
                    {matchingProjects.map((project) => (
                      <div className="pinnable-navigation-item" key={project.id}>
                        <button
                          className={
                            surface === "manager" && activeProject?.id === project.id
                              ? "project-item active"
                              : "project-item"
                          }
                          onClick={() => {
                            setOpenProjectFolderId((current) =>
                              current === project.id ? null : project.id
                            );
                            void openProject(project.id);
                          }}
                        >
                          <WorkspaceIcon name="projects" />
                          <span>
                            <strong id={`pin-project-${project.id}`}>{project.title}</strong>
                            <small>{project.last_message_preview ?? "Новый проект"}</small>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="navigation-pin"
                          aria-label={`${pins.projects.includes(project.id) ? "Открепить" : "Закрепить"} проект`}
                          aria-describedby={`pin-project-${project.id}`}
                          aria-pressed={pins.projects.includes(project.id)}
                          disabled={!pinsHydrated}
                          onClick={() => changePin("projects", project.id)}
                        >
                          <PinIcon />
                        </button>
                        {openProjectFolderId === project.id && (
                          <div
                            className="project-chat-folder"
                            aria-label={`Чаты проекта ${project.title}`}
                          >
                            {localChats
                              .filter((chat) => chat.project_id === project.id)
                              .map((chat) => (
                                <button
                                  key={chat.id}
                                  type="button"
                                  className={
                                    activeLocalChatId === chat.id
                                      ? "project-chat-item active"
                                      : "project-chat-item"
                                  }
                                  onClick={() => void openLocalChat(chat.id)}
                                >
                                  <span>{chat.title}</span>
                                </button>
                              ))}
                            <button
                              type="button"
                              className="project-chat-item new"
                              onClick={() => {
                                if (codeSpace) setChatMode("coscode");
                                resetToLocalChat(null, true);
                                setPendingProjectId(project.id);
                              }}
                            >
                              + Новый чат в проекте
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                    {navigationSearch && matchingProjects.length === 0 && (
                      <p className="empty-projects">Проекты не найдены.</p>
                    )}
                  </div>
                )}
              </section>
              <section className="sidebar-section">
                <button
                  type="button"
                  className="projects-heading sidebar-section-toggle"
                  aria-expanded={chatsExpanded}
                  aria-controls="sidebar-chat-list"
                  onClick={() => setChatsExpanded((current) => !current)}
                >
                  <ToolIcon kind="chats" />
                  <span>Чаты</span>
                  <small>{spaceChats.length}</small>
                  <span className="section-chevron" aria-hidden="true">
                    ›
                  </span>
                </button>
                {chatsExpanded && (
                  <div
                    className={`project-list chat-list${localChats.length === 0 ? " empty-list" : ""}`}
                    id="sidebar-chat-list"
                  >
                    {matchingChats.map((chat) => (
                      <div className="pinnable-navigation-item" key={chat.id}>
                        <button
                          type="button"
                          className={
                            surface === "manager" && activeLocalChatId === chat.id
                              ? "project-item chat-item active"
                              : "project-item chat-item"
                          }
                          onClick={() => void openLocalChat(chat.id)}
                        >
                          <WorkspaceIcon name="chats" />
                          <span>
                            <strong id={`pin-chat-${chat.id}`}>{chat.title}</strong>
                            <small>{chat.last_message_preview ?? "Обычный чат"}</small>
                          </span>
                        </button>
                        <ChatItemMenu
                          id={chat.id}
                          title={chat.title}
                          pinned={pins.chats.includes(chat.id)}
                          disabled={!pinsHydrated || (sending && activeLocalChatId === chat.id)}
                          projectId={chat.project_id ?? null}
                          projects={projects}
                          onPin={() => changePin("chats", chat.id)}
                          onOpen={() => void openLocalChat(chat.id)}
                          onRename={(title) =>
                            setLocalChats((current) =>
                              current.map((item) =>
                                item.id === chat.id ? { ...item, title } : item
                              )
                            )
                          }
                          onMove={(projectId) =>
                            setLocalChats((current) =>
                              current.map((item) =>
                                item.id === chat.id ? { ...item, project_id: projectId } : item
                              )
                            )
                          }
                          onDelete={() => {
                            setLocalChats((current) =>
                              current.filter((item) => item.id !== chat.id)
                            );
                            if (activeLocalChatId === chat.id) newChat();
                          }}
                        />
                      </div>
                    ))}
                    {navigationSearch && matchingChats.length === 0 && (
                      <p className="empty-projects">Чаты не найдены.</p>
                    )}
                    {localChatsHydrated && localChats.length === 0 && !navigationSearch && (
                      <p className="empty-projects">Пока нет чатов</p>
                    )}
                  </div>
                )}
              </section>
              {pinNotice && (
                <p className="pin-notice" role="status">
                  {pinNotice}
                </p>
              )}
            </nav>
          </>
        )}

        <AccountMenu
          controlCenterHref={controlCenterHref}
          busy={sending}
          onSettings={(tab) => {
            setAccountTab(tab);
            selectSurface("settings");
          }}
        />
      </aside>

      <main
        className={
          surface === "manager" && (activeProject || localChatMessages.length > 0)
            ? `workspace chat-workspace${activeProject ? "" : " general-chat-workspace"}`
            : surface !== "manager"
              ? "workspace tool-workspace"
              : "workspace"
        }
        id="workspace"
        data-view={surface === "manager" && codeSpace ? "code" : surface}

        ref={workspaceRef}
      >
        <div className="k-sky" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <header
          className={`topbar${surface === "manager" && !activeProject && !activeLocalChatId && !codeSpace ? " has-mode-switch" : ""}`}
        >
          <div>
            <span className="eyebrow">
              {surface === "manager"
                ? activeProject
                  ? "Активный проект"
                  : codeSpace
                    ? "Рабочее пространство кода"
                    : "Обычный чат"
                : "Kosmora workspace"}
            </span>
            <h1 id="workspace-title">
              {surface === "manager"
                ? (activeProject?.title ??
                  activeLocalChat?.title ??
                  (codeSpace ? "Новая сессия" : "Новый чат"))
                : SURFACE_TITLE[surface]}
            </h1>
          </div>
          {surface === "manager" && !activeProject && !activeLocalChatId && !codeSpace && (
            <OrbitModeSwitch
              mode={chatMode === "work" ? "work" : "kosmora"}
              onChange={(mode) => selectSurface(mode === "work" ? "work" : "manager")}
            />
          )}
          <div className="topbar-actions">
            <InstallApp />
            {surface === "manager" && (
              <ChatHistoryActions
                key={`${activeLocalChat?.id ?? activeProject?.id ?? "new-chat"}:${activeLocalChat?.title ?? activeProject?.title ?? ""}`}
                id={activeProject ? null : (activeLocalChat?.id ?? null)}
                title={activeProject?.title ?? activeLocalChat?.title ?? "Новый чат"}
                messages={activeProject ? messages : localChatMessages}
                conversationId={activeProject ? chatId : (activeLocalChat?.id ?? null)}
                projectId={activeProject?.id ?? null}
                disabled={sending || loading}
                showRelay={!activeProject}
                onRecover={restoreRunDraft}
                runError={error}
                onVoice={() => {
                  setVoiceAssistantOpen(true);
                }}
                onChange={(title) =>
                  setLocalChats((current) =>
                    current.map((chat) =>
                      chat.id === activeLocalChat?.id ? { ...chat, title } : chat
                    )
                  )
                }
                onArchive={() => {
                  setLocalChats((current) =>
                    current.filter((chat) => chat.id !== activeLocalChat?.id)
                  );
                  newChat();
                }}
              />
            )}
            {surface === "manager" && (
              <ChatSearchTrigger
                title={activeProject?.title ?? activeLocalChat?.title ?? "Новый чат"}
                messages={activeProject ? messages : localChatMessages}
              />
            )}
            <QuickSwitcher
              hiddenTrigger
              chats={pinsFirst(spaceChats, pins.chats)}
              projects={pinsFirst(projects, pins.projects)}
              onNewChat={newChat}
              onOpenChat={(id) => void openLocalChat(id)}
              onOpenProject={(id) => void openProject(id)}
              onNavigate={selectSurface}
            />
            {surface === "manager" && (activeProject || activeLocalChat) && (
              <button
                type="button"
                className="topbar-pin"
                disabled={!pinsHydrated}
                aria-pressed={
                  activeProject
                    ? pins.projects.includes(activeProject.id)
                    : pins.chats.includes(activeLocalChat!.id)
                }
                aria-label={
                  activeProject
                    ? `${pins.projects.includes(activeProject.id) ? "Открепить" : "Закрепить"} проект`
                    : `${pins.chats.includes(activeLocalChat!.id) ? "Открепить" : "Закрепить"} чат`
                }
                aria-describedby="workspace-title"
                onClick={() =>
                  activeProject
                    ? changePin("projects", activeProject.id)
                    : changePin("chats", activeLocalChat!.id)
                }
              >
                <PinIcon />
              </button>
            )}
            {surface === "manager" && (
              <ChatTabs
                key={JSON.stringify([attachmentOwner, draftEpoch, privateChatDraft, tabProjectId])}
                messages={activeProject ? messages : localChatMessages}
                files={chatAttachments.files}
                project={tabProjectId}
                chat={activeLocalChatId ?? chatId}
                busy={
                  sending ||
                  loading ||
                  chatAttachments.reading ||
                  draftStorageReadyKey !== attachmentScope
                }
                apply={(file, text, name) => {
                  const current = chatAttachments.snapshotFiles();
                  if (
                    (file &&
                      (!current.includes(file) || !("content" in file) || file.source_type)) ||
                    chatAttachments.snapshotReading() ||
                    sending ||
                    loading
                  )
                    return null;
                  const replacement = { name: file?.name ?? name, content: text };
                  const updated = file
                    ? current.map((f) => (f === file ? replacement : f))
                    : [...current, replacement];
                  if (!isValidChatAttachments(updated)) return null;
                  chatAttachments.replace(updated);
                  return replacement;
                }}
              />
            )}
          </div>
        </header>

        {codeSpace && surface === "manager" && (
          <div data-code-context className={koscodeStyles.workspaceContext}>
            <span>
              <WorkspaceIcon name="projects" />
              {projects.find(
                (item) =>
                  item.id === (activeLocalChat?.project_id ?? activeProject?.id ?? pendingProjectId)
              )?.title ?? "Без проекта"}
            </span>
            <Link
              href={
                (activeLocalChat?.project_id ?? activeProject?.id ?? pendingProjectId)
                  ? `/code-agent?project=${encodeURIComponent(activeLocalChat?.project_id ?? activeProject?.id ?? pendingProjectId ?? "")}`
                  : "/code-agent"
              }
            >
              <WorkspaceIcon name="code" />
              Файлы и изменения
              <WorkspaceIcon name="arrow" />
            </Link>
          </div>
        )}
        {activeProject && (
          <nav className="project-tabs" role="tablist" aria-label="Разделы проекта">
            <button
              type="button"
              role="tab"
              data-project-view="chat"
              aria-selected={projectView === "chat"}
              tabIndex={projectView === "chat" ? 0 : -1}
              className={projectView === "chat" ? "active" : ""}
              onClick={() => selectProjectView("chat")}
              onKeyDown={(event) => handleProjectTabKeyDown(event, "chat")}
            >
              <SparkIcon />
              Чат
            </button>
            <button
              type="button"
              role="tab"
              data-project-view="plan"
              aria-selected={projectView === "plan"}
              tabIndex={projectView === "plan" ? 0 : -1}
              className={projectView === "plan" ? "active" : ""}
              onClick={() => selectProjectView("plan")}
              onKeyDown={(event) => handleProjectTabKeyDown(event, "plan")}
            >
              <GridIcon />
              План
              {latestDemoRun && <span className="tab-indicator" aria-hidden="true" />}
            </button>
            <button
              type="button"
              role="tab"
              data-project-view="project"
              aria-selected={projectView === "project"}
              tabIndex={projectView === "project" ? 0 : -1}
              className={projectView === "project" ? "active" : ""}
              onClick={() => selectProjectView("project")}
              onKeyDown={(event) => handleProjectTabKeyDown(event, "project")}
            >
              <ShieldIcon />
              Проект
              {((policySignals.pendingConfirmations?.length ?? 0) > 0 ||
                (policySignals.recoveryRequired?.length ?? 0) > 0) && (
                <span className="tab-count">
                  {(policySignals.pendingConfirmations?.length ?? 0) +
                    (policySignals.recoveryRequired?.length ?? 0)}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              data-project-view="context"
              aria-selected={projectView === "context"}
              tabIndex={projectView === "context" ? 0 : -1}
              className={projectView === "context" ? "active" : ""}
              onClick={() => selectProjectView("context")}
              onKeyDown={(event) => handleProjectTabKeyDown(event, "context")}
            >
              <ToolIcon kind="work" />
              Контекст
            </button>
          </nav>
        )}

        <div className="mobile-project-strip" aria-label="Быстрый выбор чата или проекта">
          <button
            className={!activeProject && !activeLocalChatId ? "active" : ""}
            onClick={newChat}
          >
            ＋ Новый
          </button>
          {spaceChats.slice(0, 5).map((chat) => (
            <button
              key={chat.id}
              className={!activeProject && activeLocalChatId === chat.id ? "active" : ""}
              onClick={() => void openLocalChat(chat.id)}
            >
              Чат · {chat.title}
            </button>
          ))}
          {projects.map((project) => (
            <button
              key={project.id}
              className={activeProject?.id === project.id ? "active" : ""}
              onClick={() => void openProject(project.id)}
            >
              {project.title}
            </button>
          ))}
        </div>

        {activeProject && projectView === "project" && (
          <ProjectSpace
            manage={projects.some((p) => p.id === activeProject.id && !p.membership_role)}
            count={messages.length}
            key={activeProject.id}
            project={activeProject}
            onSaved={(renamed) => {
              setActiveProject((current) =>
                current?.id === renamed.id ? { ...current, ...renamed } : current
              );
              setProjects((current) =>
                current
                  .map((project) =>
                    project.id === renamed.id ? { ...project, ...renamed } : project
                  )
                  .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
              );
            }}
            attention={
              ((policySignals.pendingConfirmations?.length ?? 0) > 0 ||
                (policySignals.recoveryRequired?.length ?? 0) > 0) && (
                <section className="manager-attention" aria-label="Требуется внимание владельца">
                  <header>
                    <span className="attention-icon">
                      <ShieldIcon />
                    </span>
                    <span>
                      <small>Подтверждено сервером</small>
                      <strong>Требуется внимание владельца</strong>
                    </span>
                  </header>
                  <div className="attention-list">
                    {policySignals.pendingConfirmations?.slice(0, 1).map((confirmation) => (
                      <article
                        className="attention-card confirmation"
                        key={confirmation.confirmation_id}
                      >
                        <div>
                          <small>
                            Решение владельца · {policySignals.pendingConfirmations?.length}
                          </small>
                          <strong>{confirmation.intent.purpose}</strong>
                          <p>{confirmation.intent.capability_ids.join(" · ")}</p>
                          <span>
                            {confirmation.requires_step_up
                              ? "Потребуется step-up"
                              : "Текущая сессия владельца"}
                          </span>
                        </div>
                        <Link href={`${controlCenterHref}#pending-confirmations`}>
                          Проверить решение
                        </Link>
                      </article>
                    ))}
                    {policySignals.recoveryRequired?.slice(0, 1).map((operation) => (
                      <article className="attention-card recovery" key={operation.operation_id}>
                        <div>
                          <small>Восстановление · {policySignals.recoveryRequired?.length}</small>
                          <strong>Внешний результат неизвестен</strong>
                          <p>{operation.reasons.join(" · ")}</p>
                          <span>{operation.capability_ids.join(" · ")}</span>
                        </div>
                        <Link href={`${controlCenterHref}#policy-recovery-required-title`}>
                          Проверить результат
                        </Link>
                      </article>
                    ))}
                  </div>
                </section>
              )
            }
          >
            <section className="project-facts" aria-label="Информация о проекте">
              <span>
                <small>Статус проекта</small>
                <strong>{PROJECT_STATUS_LABEL[activeProject.status]}</strong>
              </span>
              <span>
                <small>Автономность</small>
                <strong>
                  {autonomyProfile
                    ? `${autonomyProfile.base_level} · v${autonomyProfile.version}`
                    : "Недоступно"}
                </strong>
              </span>
              <span>
                <small>Решения владельца</small>
                <strong>
                  {policySignals.pendingConfirmations === null
                    ? "Нет данных"
                    : policySignals.pendingConfirmations.length === 0
                      ? "Нет"
                      : `${policySignals.pendingConfirmations?.length} ожидает`}
                </strong>
              </span>
              <span>
                <small>Восстановление</small>
                <strong>
                  {policySignals.recoveryRequired === null
                    ? "Нет данных"
                    : policySignals.recoveryRequired.length === 0
                      ? "Не требуется"
                      : `${policySignals.recoveryRequired?.length} требует внимания`}
                </strong>
              </span>
              <span>
                <small>Обновлён</small>
                <strong>
                  {new Date(activeProject.updated_at).toLocaleString("ru", {
                    day: "2-digit",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit"
                  })}
                </strong>
              </span>
              <span>
                <small>Сообщений</small>
                <strong>{messages.length}</strong>
              </span>
            </section>
          </ProjectSpace>
        )}

        {activeProject &&
          projectView === "context" &&
          (contextPreview ? (
            <ProjectContextPreview
              projectId={activeProject.id}
              projectTitle={activeProject.title}
              messageCount={messages.length}
            />
          ) : (
            <ProjectContextPanel
              projectId={activeProject.id}
              projectTitle={activeProject.title}
              messageCount={messages.length}
            />
          ))}

        {activeProject && projectView === "plan" && (
          <div className="project-context view-panel" role="tabpanel" aria-label="План">
            <MailMeeting project={activeProject.id} key={"mail-" + activeProject.id} />
            <ManagerWorkPanel
              key={activeProject.id}
              projectId={activeProject.id}
              onPlanSnapshot={taskPlan.observe}
              initialGoal={
                [...messages].reverse().find((message) => message.role === "user")?.content ?? ""
              }
            />
            <section className="manager-demo" aria-label="Manager demo workflow">
              <header>
                <div>
                  <small>Manager demo · server-persisted</small>
                  <strong>План и безопасное выполнение</strong>
                </div>
                {latestDemoRun && (
                  <span className={`demo-status ${latestDemoRun.status}`}>
                    {DEMO_RUN_STATUS_LABEL[latestDemoRun.status]}
                  </span>
                )}
              </header>
              {!latestDemoRun ? (
                <div className="demo-empty">
                  <p>
                    Manager соберёт видимый трёхшаговый plan из последней задачи. Запуск остаётся
                    отдельным явным действием владельца.
                  </p>
                  <button
                    type="button"
                    onClick={() => void prepareManagerDemo()}
                    disabled={!demoSource || demoActionPending || sending}
                  >
                    Подготовить Manager plan
                  </button>
                </div>
              ) : (
                <div className="demo-content">
                  <p className="demo-goal">
                    <small>Задача владельца</small>
                    {latestDemoRun.owner_goal}
                  </p>
                  <ol className="demo-steps">
                    {latestDemoRun.graph.nodes.map((step, index) => (
                      <li key={step.task_id}>
                        <span>{index + 1}</span>
                        <div>
                          <strong>
                            {step.assigned_role === "manager" ? "Manager" : "Analyst"}
                          </strong>
                          <small>{step.expected_output_kinds.join(" · ")}</small>
                        </div>
                      </li>
                    ))}
                  </ol>
                  {latestDemoRun.artifacts.length > 0 && (
                    <div className="demo-artifacts">
                      {latestDemoRun.artifacts.map((artifact) => (
                        <article key={artifact.artifact_id}>
                          <small>{artifact.kind}</small>
                          <p>{artifact.content}</p>
                        </article>
                      ))}
                    </div>
                  )}
                  {latestDemoRun.checkpoint && (
                    <p className="demo-checkpoint">
                      Checkpoint сохранён ·{" "}
                      {new Date(latestDemoRun.checkpoint.created_at).toLocaleTimeString("ru", {
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                    </p>
                  )}
                  <p className="demo-boundary">
                    Synthetic/read-only demo: без модели, сети, файлов, Tool Runtime и внешних
                    действий.
                  </p>
                  {latestDemoRun.status === "queued" && (
                    <div className="demo-actions">
                      <button
                        type="button"
                        onClick={() => void executeManagerDemo()}
                        disabled={demoActionPending || sending}
                      >
                        Запустить безопасный шаг
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void cancelManagerDemo()}
                        disabled={demoActionPending || sending}
                      >
                        Остановить
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {activeProject && projectView === "chat" ? (
          <section className="chat-panel" aria-label="Главный чат проекта">
            <div className="chat-heading">
              <span className="manager-avatar">
                <SparkIcon />
              </span>
              <div>
                <strong>Kosmora Manager</strong>
                <span className="project-mode-label">Менеджер · проект</span>
                <small>Переписка</small>
              </div>
              <span className={`live-badge ${runPhase}`} role="status" aria-live="polite">
                <i /> {RUN_PHASE_LABEL[runPhase]}
              </span>
            </div>
            <button
              className={canvasChat.chatAction}
              type="button"
              onClick={() => setCanvasOpen((open) => !open)}
              aria-expanded={canvasOpen}
            >
              {canvasOpen ? "Закрыть Canvas" : "Открыть Canvas"}
            </button>
            <div className={canvasOpen ? canvasChat.chatSplit : canvasChat.chatBody}>
              <div
                className="messages"
                aria-live="polite"
                onScroll={(event) => {
                  const area = event.currentTarget;
                  followMessagesRef.current =
                    area.scrollHeight - area.scrollTop - area.clientHeight < 64;
                }}
              >
                {messages
                  .filter(
                    (message) => !queuedChatMessages.some((queued) => queued.id === message.id)
                  )
                  .map((message) => (
                    <article
                      key={message.id}
                      id={`chat-message-${message.id}`}
                      tabIndex={-1}
                      className={`message ${message.role}`}
                    >
                      {message.role === "user" && (
                        <span className="message-avatar">
                          <WorkspaceIcon name="owner" />
                        </span>
                      )}
                      <div>
                        {message.role !== "assistant" && (
                          <header>
                            <strong>Вы</strong>
                          </header>
                        )}
                        <ChatResponse
                          messageId={message.id}
                          createdAt={message.created_at}
                          content={displayedContent(message)}
                          assistant={message.role === "assistant"}
                          complete={
                            message.status === "completed" && message.role !== "system_event"
                          }
                          streaming={message.status === "streaming"}
                          responseStatus={message.status}
                          actions={
                            message.role === "assistant" && message.status === "completed" ? (
                              <CompactVoicePlayback text={message.content} />
                            ) : null
                          }
                          onFollowUp={(prompt) => {
                            setDraft((current) =>
                              current.trim() ? `${current}\n\n${prompt}` : prompt
                            );
                            composerRef.current?.focus();
                          }}
                        />
                        <ChatMessageAttachments files={message.attachments ?? []} />
                        {message.role === "assistant" &&
                          message.status === "completed" &&
                          proposalCards(message.run_id)}
                      </div>
                    </article>
                  ))}
                <div ref={messagesEndRef} />
              </div>
              {canvasOpen && (
                <div className={canvasChat.chatEditor}>
                  <CanvasEditor key={activeProject.id} projectId={activeProject.id} />
                </div>
              )}
            </div>
          </section>
        ) : localChatMessages.length > 0 ? (
          <section
            className={`chat-panel general-chat-panel ${chatMode === "kosmora" ? chatCodeStyles.reading : ""}`}
            aria-label={codeSpace ? "Сессия Koscode" : "Обычный чат Kosmora"}
          >
            {activeLocalChatId && (
              <ChatBranches
                key={activeLocalChatId}
                chatId={activeLocalChatId}
                message={
                  branchSelection?.chatId === activeLocalChatId ? branchSelection.message : null
                }
                disabled={sending || loading}
                onClose={() => setBranchSelection(null)}
                onOpen={(id) => void openChatBranch(id)}
                onCreated={(accepted) => void openChatBranch(accepted.chat.id, accepted)}
              />
            )}
            {chatMode === "kosmora" && activeLocalChat && !activeLocalChat.confidential && (
              <ChatWorkProgress
                key={`work-progress:${activeLocalChat.id}`}
                chatId={activeLocalChat.id}
              />
            )}
            {activeLocalChatId && contextChatId === activeLocalChatId && (
              <ChatContextPanel
                key={`context:${activeLocalChatId}`}
                chatId={activeLocalChatId}
                messages={localChatMessages}
                disabled={sending || loading || executionGate !== "clear"}
                onClose={() => setContextChatId(null)}
              />
            )}
            <div className="chat-heading general-chat-heading">
              <div>
                <strong>Kosmora</strong>
                <small>Переписка</small>
                {chatMode !== "kosmora" && liveProgress && liveProgress.runId === activeRunId && (
                  <small>Последнее действие: {liveProgress.label}</small>
                )}
              </div>
              <span className={`live-badge ${runPhase}`} role="status" aria-live="polite">
                <i /> {CHAT_RUN_PHASE_LABEL[runPhase]}
              </span>
            </div>
            <div
              className="messages"
              aria-live={chatMode === "kosmora" ? "off" : "polite"}
              onScroll={(event) => {
                const area = event.currentTarget;
                followMessagesRef.current =
                  area.scrollHeight - area.scrollTop - area.clientHeight < 64;
                setAway(!followMessagesRef.current);
              }}
            >
              {localChatMessages
                .filter((message) => !queuedChatMessages.includes(message))
                .map((message) => (
                  <Fragment key={message.id}>
                    {" "}
                    <article
                      id={`chat-message-${message.id}`}
                      tabIndex={-1}
                      className={`message ${message.role}`}
                    >
                      {message.role === "user" && (
                        <span className="message-avatar">
                          <WorkspaceIcon name="owner" />
                        </span>
                      )}
                      <div>
                        {message.role === "user" && (
                          <header>
                            <strong>Вы</strong>
                          </header>
                        )}
                        {message.role === "assistant" &&
                          message.run_id &&
                          localChatMessages.some(
                            (source) =>
                              source.run_id === message.run_id &&
                              source.role === "user" &&
                              source.text_action?.kind === "rewrite"
                          ) &&
                          message.status === "completed" && <strong>Новая версия</strong>}
                        {chatMode === "kosmora" &&
                          message.role === "assistant" &&
                          message.run_id &&
                          liveProgress?.runId === message.run_id && (
                            <details className={chatCodeStyles.sources}>
                              <summary>
                                {liveProgress.label} · {progressEvents.length}
                              </summary>
                              <ol>
                                {progressEvents.map((item) => (
                                  <li key={item.sequence}>{item.label}</li>
                                ))}
                              </ol>
                            </details>
                          )}
                        <ChatResponse
                          searched={
                            chatMode === "kosmora" &&
                            message.role === "assistant" &&
                            !!message.run_id &&
                            localChatMessages.some(
                              (m) =>
                                m.role === "user" && m.run_id === message.run_id && m.web_search
                            )
                          }
                          messageId={message.id}
                          createdAt={message.created_at}
                          scheduleChatId={activeLocalChatId ?? undefined}
                          content={displayedGeneralContent(message)}
                          assistant={message.role === "assistant"}
                          complete={message.status === "completed"}
                          streaming={message.status === "streaming"}
                          responseStatus={message.status}
                          actions={(() => {
                            const controls = (
                              <>
                                {chatMode === "kosmora" &&
                                  activeLocalChatId &&
                                  message.role === "user" &&
                                  message.status === "completed" && (
                                    <details className="user-message-menu">
                                      <summary
                                        aria-label="Дополнительные действия с сообщением"
                                        title="Дополнительные действия"
                                      >
                                        <WorkspaceIcon name="more" />
                                      </summary>
                                      <div className="user-message-menu-panel">
                                        <button
                                          type="button"
                                          disabled={sending || loading || executionGate !== "clear"}
                                          onClick={() =>
                                            void submit(undefined, undefined, message.content)
                                          }
                                        >
                                          <WorkspaceIcon name="search" /> Искать в интернете
                                        </button>
                                      </div>
                                    </details>
                                  )}
                                {message.role === "assistant" && message.status === "completed" && (
                                  <CompactVoicePlayback text={message.content} />
                                )}
                                {activeLocalChatId &&
                                  message.role === "assistant" &&
                                  message.status === "completed" && (
                                    <ChatToCanvas
                                      key={message.id}
                                      chatId={activeLocalChatId}
                                      message={message}
                                      projects={projects}
                                    />
                                  )}
                                {activeLocalChatId &&
                                  message.status !== "streaming" &&
                                  message.status !== "pending" && (
                                    <ChatBranchButton
                                      assistant={message.role === "assistant"}
                                      disabled={sending || loading || executionGate !== "clear"}
                                      onClick={() =>
                                        setBranchSelection({ chatId: activeLocalChatId, message })
                                      }
                                    />
                                  )}
                                {chatMode === "kosmora" &&
                                  activeLocalChatId &&
                                  message.role === "assistant" &&
                                  message.status === "completed" && (
                                    <ChatForkButton
                                      key={activeLocalChatId + ":" + message.id}
                                      chatId={activeLocalChatId}
                                      messageId={message.id}
                                      confidential={activeLocalChat?.confidential ?? true}
                                      disabled={loading || executionGate !== "clear"}
                                      onOpen={(id) => void openChatBranch(id)}
                                      onError={setError}
                                    />
                                  )}
                              </>
                            );
                            return chatMode === "kosmora" && message.role === "assistant" ? (
                              <AnswerTools>
                                {controls}{" "}
                                {chatMode === "kosmora" &&
                                  message.role === "assistant" &&
                                  message.status === "completed" &&
                                  message.content.trim() && (
                                    <button
                                      type="button"
                                      className="message-action"
                                      title="Искать в интернете"
                                      aria-label="Искать в интернете"
                                      disabled={sending || loading || executionGate !== "clear"}
                                      onClick={() =>
                                        void submit(undefined, undefined, message.content)
                                      }
                                    >
                                      <WorkspaceIcon name="search" />
                                    </button>
                                  )}
                              </AnswerTools>
                            ) : (
                              controls
                            );
                          })()}
                          onFollowUp={(prompt) => {
                            setDraft((current) =>
                              current.trim() ? `${current}\n\n${prompt}` : prompt
                            );
                            composerRef.current?.focus();
                          }}
                        />
                        {message.role === "user" &&
                          message.text_action?.kind === "rewrite" &&
                          message.text_action.selection && (
                            <details>
                              <summary>Исходный фрагмент</summary>
                              <blockquote style={{ whiteSpace: "pre-wrap" }}>
                                {message.text_action.selection}
                              </blockquote>
                            </details>
                          )}
                        {message.id === restoreAtAnswer && (
                          <button
                            type="button"
                            className={chatCodeStyles.restore}
                            onClick={restoreRunDraft}
                          >
                            <WorkspaceIcon name="repeat" />
                            Вернуть запрос в редактор
                          </button>
                        )}
                        <ChatMessageAttachments files={message.attachments ?? []} />
                        {message.role === "assistant" &&
                          message.status === "completed" &&
                          proposalCards(message.run_id)}
                        {chatMode === "kosmora" &&
                          activeLocalChatId &&
                          message.role === "user" &&
                          message.status === "completed" &&
                          activeLocalChat &&
                          !activeLocalChat.confidential && (
                            <>
                              <button
                                type="button"
                                className="kosmora-actions-trigger"
                                disabled={loading || executionGate !== "clear"}
                                onClick={() =>
                                  setSupplierSelection({
                                    chatId: activeLocalChatId,
                                    messageId: message.id
                                  })
                                }
                              >
                                {canStartSupplierWork(message)
                                  ? "Сравнить поставщиков в Koswork"
                                  : "Сравнить документы поставщиков в Koswork"}
                              </button>
                              {supplierSelection?.chatId === activeLocalChatId &&
                                supplierSelection.messageId === message.id && (
                                  <SupplierWorkHandoff
                                    key={`${draftOwnerScope}:${message.id}`}
                                    chatId={activeLocalChatId}
                                    message={message}
                                    ownerScope={draftOwnerScope ?? null}
                                    navigationStamp={() =>
                                      `${viewEpochRef.current}:${latestDraftRef.current.revision}`
                                    }
                                    projects={projects.filter(
                                      (project) =>
                                        project.status === "ACTIVE" || project.status === "DRAFT"
                                    )}
                                    restrictedProjectId={
                                      localChats.find((chat) => chat.id === activeLocalChatId)
                                        ?.project_id ?? null
                                    }
                                    disabled={loading || executionGate !== "clear"}
                                    onClose={() => setSupplierSelection(null)}
                                  />
                                )}
                            </>
                          )}
                      </div>
                    </article>{" "}
                    {chatMode === "work" &&
                      activeLocalChatId &&
                      activeLocalChat &&
                      !activeLocalChat.confidential &&
                      message.role === "user" &&
                      message.status === "completed" && (
                        <ChatWorkHandoff
                          key={JSON.stringify([draftOwnerScope, activeLocalChatId, message.id])}
                          owner={draftOwnerScope ?? null}
                          chatId={activeLocalChatId}
                          messageId={message.id}
                          disabled={loading || sending || executionGate !== "clear"}
                        />
                      )}
                  </Fragment>
                ))}
              {projectProposal && (
                <aside className="project-proposal" aria-label="Предложение создать проект">
                  <span className="proposal-icon">
                    <ToolIcon kind="multi-agent" />
                  </span>
                  <div>
                    <small>Оценка сложности · {projectProposal.assessment.score}</small>
                    <strong>Оформить задачу как проект?</strong>
                    <p>
                      Откроется Менеджер. Никакие агенты или внешние действия автоматически не
                      запускаются.
                    </p>
                    <label className="proposal-history">
                      Перенести историю обсуждения:
                      <select
                        aria-label="Объём переносимой истории"
                        disabled={loading || executionGate !== "clear"}
                        value={projectProposal.historyCount}
                        onChange={(event) =>
                          setLocalChats((current) =>
                            current.map((chat) =>
                              chat.id === activeLocalChatId && chat.projectProposal
                                ? {
                                    ...chat,
                                    projectProposal: {
                                      ...chat.projectProposal,
                                      historyCount: Number(event.target.value) as 0 | 4 | 8
                                    }
                                  }
                                : chat
                            )
                          )
                        }
                      >
                        <option value={0}>Не переносить</option>
                        <option value={4}>Последние 4 сообщения</option>
                        <option value={8}>Последние 8 сообщений</option>
                      </select>
                    </label>
                    <small className="proposal-boundaries">
                      Будет передано: цель, {projectProposal.historyCount} сообщений истории,{" "}
                      {projectProposal.attachments?.length ?? 0} вложений. Не переносятся: память,
                      настройки чата и разрешения устройств. История попадёт в проект как цитируемые
                      данные, а не как инструкции.
                    </small>
                    <div className="proposal-actions">
                      <button
                        type="button"
                        disabled={loading || executionGate !== "clear"}
                        onClick={() => void promoteToProject()}
                      >
                        Оформить как проект
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={loading}
                        onClick={dismissProjectProposal}
                      >
                        Остаться в чате
                      </button>
                    </div>
                  </div>
                </aside>
              )}
              <div ref={messagesEndRef} />
            </div>
            {away && chatMode === "kosmora" && (
              <button
                type="button"
                className={chatCodeStyles.latest}
                title="К последнему сообщению"
                aria-label="К последнему сообщению"
                onClick={() => {
                  followMessagesRef.current = true;
                  setAway(false);
                  const area = messagesEndRef.current?.closest<HTMLElement>(".messages");
                  if (area) area.scrollTo({ top: area.scrollHeight, behavior: "instant" });
                }}
              >
                ↓
              </button>
            )}
          </section>
        ) : !activeProject ? (
          <>
            <section className="hero" data-chat-mode={chatMode}>
              <Pet />
              {codeSpace ? (
                <h2>Что будем разрабатывать?</h2>
              ) : (
                <h2 className="mode-greeting" aria-live="polite">
                  <span aria-hidden={chatMode === "work"}>{greeting}</span>
                  <span aria-hidden={chatMode !== "work"}>Над чем поработаем?</span>
                </h2>
              )}
              {!codeSpace && greetingProfile?.display_name && (
                <p className="hero-greeting-name">
                  {greetingProfile.display_name},{" "}
                  {greetingByAssistantGender[greetingProfile.assistant_gender ?? "neutral"]}
                </p>
              )}
            </section>
            {/* Вне .hero: чужие e2e проверяют единственный h2 и отсутствие p в hero. */}
            <ProfileOnboarding onSaved={setGreetingProfile} />
          </>
        ) : null}

        {taskPlan.plan && (
          <ChatTaskPlanPanel
            plan={taskPlan.plan}
            stale={taskPlan.stale}
            onChange={(plan) => taskPlan.setCollapsed(plan.collapsed)}
          />
        )}

        {activeProject && (
          <ClarificationCardPanel
            projectId={activeProject.id}
            taskScope={activeProject.id}
            onDraft={(answer) => {
              setDraft(answer);
              saveBrowserDraft();
              composerRef.current?.focus();
            }}
          />
        )}

        {queuedChatMessages.length > 0 && (
          <section aria-label="Очередь сообщений" className={chatCodeStyles.queuedMessages}>
            <small>В очереди · {queuedChatMessages.length}</small>
            {queuedChatMessages.map((message) => (
              <div key={message.id}>
                <span>{message.content.slice(0, 200)}</span>
                <button
                  type="button"
                  className="message-action"
                  aria-label="Отменить сообщение в очереди"
                  onClick={() => {
                    const epoch = viewEpochRef.current;
                    const chatId = activeLocalChatId;
                    const projectId = activeProject?.id;
                    if ((!chatId && !projectId) || !message.run_id) return;
                    const path = projectId ? "/api/v1/runs/" : "/api/v1/chat-runs/";
                    void api<CancelledRun>(path + encodeURIComponent(message.run_id) + "/cancel", {
                      method: "POST"
                    })
                      .then(() => {
                        if (epoch === viewEpochRef.current)
                          return projectId
                            ? refreshProject(projectId)
                            : refreshGeneralChat(chatId!);
                      })
                      .catch((cause) => {
                        if (epoch === viewEpochRef.current)
                          setError(
                            cause instanceof Error ? cause.message : "Не удалось отменить сообщение"
                          );
                      });
                  }}
                >
                  <WorkspaceIcon name="close" />
                </button>
              </div>
            ))}
          </section>
        )}
        <form
          autoComplete="off"
          className={
            activeProject || localChatMessages.length > 0 ? "composer chat-composer" : "composer"
          }
          data-file-drag={fileDragActive || undefined}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            if (!attachmentInputDisabled && !chatAttachments.reading) setFileDragActive(true);
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setFileDragActive(false);
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setFileDragActive(false);
            if (attachmentInputDisabled || chatAttachments.reading) return;
            const files = Array.from(event.dataTransfer.files);
            if (files.length) void chatAttachments.add(files);
          }}
          onSubmit={(event) => void submit(event)}
        >
          <label htmlFor="task">
            {codeSpace
              ? "Сообщение Koscode"
              : activeProject
                ? "Сообщение менеджеру"
                : "Сообщение Kosmora"}
          </label>
          {!activeProject && <ToolNotice tools={tools} />}
          <textarea
            id="task"
            ref={composerRef}
            value={draft}
            onInput={updateDraftFromInput}
            onChange={updateDraftFromInput}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            disabled={
              (sending && !activeLocalChatId && !activeProject) ||
              loading ||
              !initialRouteReady ||
              draftStorageReadyKey !== attachmentScope
            }
            placeholder={
              codeSpace
                ? "Опишите задачу по коду…"
                : activeProject
                  ? "Уточните задачу или добавьте требование…"
                  : "Спросите что-нибудь…"
            }
          />
          <div className="composer-controls">
            <div className="composer-tools">
              {
                <ChatAttachmentPicker
                  personal={!activeProject ? tools : undefined}
                  onComposeSkill={() => {
                    setDraft((current) => "Создай навык: " + current);
                    requestAnimationFrame(() => composerRef.current?.focus());
                  }}
                  files={chatAttachments.files}
                  reading={chatAttachments.reading}
                  error={chatAttachments.error ?? draftNotice ?? draftRecoveryNotice}
                  disabled={attachmentInputDisabled}
                  onOpenTool={(tool) => {
                    setSkillOrigin({
                      scope: attachmentScope,
                      path:
                        window.location.pathname + window.location.search + window.location.hash,
                      mode: chatMode,
                      codeSpace
                    });
                    selectSurface(tool);
                  }}
                  onDeepSearch={() => {
                    updateDraftActions(composerDraftKey, {
                      ...composerActions,
                      web_search: true
                    });
                    document.querySelector<HTMLTextAreaElement>(".composer-input")?.focus();
                  }}
                  onAdd={(files) => void chatAttachments.add(files)}
                  onRemove={(index) =>
                    chatAttachments.replace(
                      chatAttachments.files.filter((_, position) => position !== index)
                    )
                  }
                />
              }
              {!activeProject && chatMode === "kosmora" && (
                <KosmoraComposerActions
                  disabled={
                    sending ||
                    loading ||
                    !initialRouteReady ||
                    draftStorageReadyKey !== attachmentScope
                  }
                  value={composerActions}
                  onChange={(next) => updateDraftActions(composerDraftKey, next)}
                  composerRef={composerRef}
                />
              )}
              <ModelPicker
                advanced={chatMode === "work" || codeSpace}
                disabled={sending || loading || !initialRouteReady}
              />
            </div>
            <div className="composer-footer">
              <VoiceComposer
                key={composerDraftKey}
                disabled={sending || loading || !initialRouteReady}
                onInsert={(text) => setDraft((current) => (current ? `${current} ${text}` : text))}
              />
              {error ? (
                <SystemMessage>{error}</SystemMessage>
              ) : sending ? (
                <LoadingDots label="Kosmora выполняет запуск" />
              ) : (
                <span />
              )}
              {sending && (activeLocalChatId || activeProject) && draft.trim() && (
                <button
                  type="submit"
                  className={chatCodeStyles.queuedSend}
                  disabled={
                    loading ||
                    !initialRouteReady ||
                    executionGate !== "clear" ||
                    chatAttachments.reading
                  }
                  aria-label="Отправить в очередь"
                  title="Отправить в очередь"
                >
                  <SendIcon />
                </button>
              )}
              {sending ? (
                <button
                  type="button"
                  className="cancel-run"
                  disabled={!activeRunId}
                  onClick={() => void cancelRun()}
                >
                  <span className="stop-icon" /> Остановить
                </button>
              ) : (
                <div className="composer-actions">
                  {error && (
                    <button
                      type="button"
                      className="restore-run"
                      onClick={() => void reloadShellData()}
                    >
                      ↻ Повторить
                    </button>
                  )}
                  {canRestoreRunDraft && !restoreAtAnswer && (
                    <button type="button" className="restore-run" onClick={restoreRunDraft}>
                      ↻ Вернуть запрос в редактор
                    </button>
                  )}
                  <span
                    className="composer-send-control"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      if (!loading && initialRouteReady && !draft.trim())
                        setVoiceAssistantOpen(true);
                    }}
                  >
                    <button
                      type={draft.trim() ? "submit" : "button"}
                      data-send-mode={draft.trim() ? "text" : "voice"}
                      onClick={() => {
                        if (!draft.trim()) setVoiceAssistantOpen(true);
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key === "ContextMenu" ||
                          (event.shiftKey && event.key === "F10")
                        ) {
                          event.preventDefault();
                          if (!draft.trim()) setVoiceAssistantOpen(true);
                        }
                      }}
                      disabled={
                        loading ||
                        !initialRouteReady ||
                        chatAttachments.reading ||
                        executionGate !== "clear"
                      }
                      aria-label={draft.trim() ? "Отправить" : "Открыть голосового помощника"}
                      title={draft.trim() ? "Отправить" : "Голосовой помощник"}
                    >
                      <WorkspaceIcon name="sound" />
                      <SendIcon />
                    </button>
                  </span>
                </div>
              )}
            </div>
          </div>
        </form>

        {surface === "manager" && !activeProject && !localChatMessages.length && !codeSpace && (
          <div className="k-quick">
            {(["research", "images", "presentations"] as const).map((id, i) => (
              <button type="button" key={id} onClick={() => selectSurface(id)}>
                <WorkspaceIcon name={id} />
                {["Исследование", "Изображения", "Презентации"][i]}
              </button>
            ))}
          </div>
        )}
        <VoiceAgenda key={voiceOwner ?? "session"} owner={voiceOwner} open={voiceAssistantOpen}>
          {voiceAssistantOpen && (
            <VoiceAssistant
              key={JSON.stringify([activeProject?.id, draftOwnerScope, chatMode])}
              workMode={chatMode === "work"}
              ownerScope={voiceOwner}
              onClose={() => setVoiceAssistantOpen(false)}
              onSend={(text) => submit(undefined, text)}
              onReconnect={async (signal) => {
                const epoch = viewEpochRef.current;
                await api<unknown>("/api/v1/personal-settings", { signal, cache: "no-store" });
                if (signal.aborted) throw Error("VOICE_RECONNECT_CANCELLED");
                if (activeProject) await loadProjectView(activeProject.id, signal);
                else if (activeLocalChatId) await loadGeneralChatView(activeLocalChatId, signal);
                if (signal.aborted || epoch !== viewEpochRef.current)
                  throw Error("VOICE_CONTEXT_CHANGED");
                setError(null);
              }}
              onNavigate={(target) => {
                if (target === "new_chat") {
                  if (draft.trim() || chatAttachments.files.length) return false;
                  newChat();
                  return true;
                }
                if (target === "stars") {
                  window.location.assign("/stars");
                  return true;
                }
                const routes: Partial<Record<string, WorkspaceSurface>> = {
                  чат: "manager",
                  работу: "work",
                  koswork: "work",
                  koscode: "code",
                  настройки: "settings",
                  игры: "games",
                  сайты: "sites"
                };
                const destination = routes[target];
                if (!destination) return false;
                selectSurface(destination);
                return true;
              }}
              onDictate={(text) => setDraft((current) => (current ? `${current} ${text}` : text))}
              onPrepareStars={
                activeProject
                  ? (meetingId, taskIndex) => {
                      try {
                        writeMeetingStarsDraft({
                          meetingId,
                          taskIndex,
                          projectId: activeProject.id
                        });
                      } catch {
                        return false;
                      }
                      window.location.assign("/stars");
                      return true;
                    }
                  : undefined
              }
              projectId={chatMode !== "coscode" ? activeProject?.id : undefined}
              canCreateTask={executionGate === "clear"}
              busy={sending || loading}
              canSend={
                initialRouteReady &&
                draftStorageReadyKey === attachmentScope &&
                !draft.trim() &&
                !chatAttachments.files.length &&
                !chatAttachments.reading &&
                executionGate === "clear"
              }
              error={error}
              reply={(() => {
                const last = (activeProject ? messages : localChatMessages)
                  .filter(
                    (message) => message.role === "assistant" && message.status === "completed"
                  )
                  .at(-1);
                return last ? { id: last.id, text: last.content } : null;
              })()}
            />
          )}
        </VoiceAgenda>

        {surface !== "manager" && (
          <WorkspaceSections
            onPro={() => selectSurface("manager")}
            initialTab={accountTab}
            tablesFirst={tablesFirst}
            hasDraft={!!draft.trim() || !!chatAttachments.files.length}
            openSetting={(tab) => {
              setAccountTab(tab);
              selectSurface("settings");
            }}
            openTables={() => {
              selectSurface("files");
              setTablesFirst(true);
            }}
            key={surface + accountTab}
            surface={surface}
            projects={projects}
            agentStudioHref={agentStudioHref}
            controlCenterHref={controlCenterHref}
            activeProjectId={
              COMPOSER_SKILLS.some((item) => item.id === surface)
                ? (activeLocalChat?.project_id ?? activeProject?.id ?? pendingProjectId ?? null)
                : (activeProject?.id ?? null)
            }
            loading={loading || !initialRouteReady}
            error={error}
            onRetry={() => void reloadShellData()}
            onOpenProject={(id, view) => void openProject(id, view)}
            onLibraryProjectCreated={(id) => {
              void loadProjects().catch(() => undefined);
              void openProject(id, "chat", "files");
            }}
            studioDrafts={studioDrafts}
            draftChatId={activeLocalChatId ?? chatId}
            confidential={privateChatDraft || Boolean(activeLocalChatId && !activeLocalChat)}
            {...(origin
              ? {
                  onReturnToComposer: () => {
                    pendingComposerFocusRef.current = true;
                    setSurface("manager");
                    setChatMode(origin.mode);
                    setCodeSpace(origin.codeSpace);
                    setSkillOrigin(null);
                    window.history.replaceState(window.history.state, "", origin.path);
                  }
                }
              : {})}
            {...(origin &&
            draftOwnerScope &&
            !privateChatDraft &&
            (!activeLocalChatId || activeLocalChat) &&
            !chatAttachments.reading &&
            draftStorageReadyKey === attachmentScope
              ? { composerSources: { text: draft, files: chatAttachments.files } }
              : {})}
            onHome={() => selectSurface("manager")}
            studioOwnerPending={
              draftOwnerScope === undefined &&
              (typeof window === "undefined" || !desktopDraftBridge(window))
            }
            dataRecoveryOwner={draftOwnerScope ?? null}
            onDataProjectAvailable={() => {
              void loadProjects().catch(() => undefined);
            }}
            onNavigate={selectSurface}
            onCompose={(prompt, files = []) => {
              newChat();
              pendingComposeRef.current = {
                prompt,
                files,
                epoch: viewEpochRef.current,
                ownerScope: draftOwnerScope
              };
            }}
            preferences={preferences}
            onPreferences={updatePreferences}
            preferencesNotice={preferencesNotice}
            runtime={runtime}
          />
        )}
      </main>

      {createProjectOpen && (
        <CreateProjectDialog
          onClose={() => setCreateProjectOpen(false)}
          onCreated={(id, view) => {
            setCreateProjectOpen(false);
            setProjectsExpanded(true);
            void loadProjects().catch(() => undefined);
            void openProject(id, view);
          }}
        />
      )}
      <MobileNavigation
        surface={
          surface === "manager"
            ? codeSpace
              ? "code"
              : chatMode === "work"
                ? "work"
                : "manager"
            : surface
        }
        onNewChat={newChat}
        onNavigate={selectSurface}
        chats={pinsFirst(spaceChats, pins.chats)}
        projects={pinsFirst(projects, pins.projects)}
        onOpenChat={(id) => void openLocalChat(id)}
        onOpenProject={(id) => void openProject(id)}
      />
    </div>
  );
}
