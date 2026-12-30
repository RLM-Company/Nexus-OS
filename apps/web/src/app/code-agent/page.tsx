"use client";
import { Companion } from "../companion";

import Link from "next/link";
import { KoscodeNavigation } from "../koscode-navigation";
import { WorkspaceModeMenu, AccountMenu } from "../workspace-navigation";
import { WorkspaceIcon } from "../workspace-icons";
import { SidebarResize, useSidebarWidth, useSidebarCollapse } from "../sidebar-resize";
import { useCodeEditorNavigationGuard } from "./editor-navigation";
import { CodeRepairControl } from "./repair-control";
import { acceptsCodeSnapshot, type CodeSnapshotStamp } from "./snapshot-order";
import { CodeCheckEvidence, hasVerifiedCodeCheck } from "./check-evidence";
import { VoiceComposer } from "../voice/voice-composer";
import { FormaWorkbench } from "../forma/forma-workbench";
import { TaskRuntimeInterval } from "../task-runtime-interval";
import { GithubRunMonitor } from "./github-run-monitor";
import { TerminalOutput } from "../ui/terminal-output";
import { CodePatchEditor } from "./patch-editor";
import { codePatchMessages, type CodePatchPreview } from "./patch-client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import styles from "./code-agent.module.css";
import { codeAgentUnifiedDiff } from "./unified-diff";
import { CodeRepositoryContext } from "./repository-context";
import { GithubIssuesPicker } from "./github-issues-picker";
import { GithubIssueContextEditor } from "./github-issue-context-editor";
import { issueInputSize, type IssueContext } from "./github-issues-client";
import { draftKey, editorIdentity, type LocalCodeDraft } from "./session-drafts";
import { useEditorDrafts } from "./use-editor-drafts";

type FileChange = { path: string; before: string | null; content: string };
type CheckAttempt = {
  run_version: number;
  base_sha: string;
  proposal_hash: string;
  review_hash?: string;
  check_type: "syntax" | "node-test" | "forma";
  diff: string;
  diff_sha256: string;
  status: string;
  exitCode: number | null;
  snapshotDigest: string;
  cleanupVerified?: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  journal: Array<{ event: string; detail: string }>;
};
type EditorAction = "update" | "replace" | "review" | "reconcile";

type Run = {
  project_id?: string;
  editor_scope?: string;
  id: string;
  version?: number;
  status: string;
  capabilities?: { repair_once?: number };
  repair_request?: {
    review_hash: string;
    state: string;
    source_snapshot_digest: string;
    source_check: {
      status: string;
      stdout: string;
      stderr: string;
      truncated: boolean;
      exitCode?: number | null;
    };
  };
  task: string;
  clarifications?: Array<{ id: string; text: string; at: string }>;
  applied_clarification_count?: number;
  repository?: string;
  base_branch: string;
  expected_base_sha?: string;
  base_sha: string;
  proposal_hash?: string;
  publication_token?: string;
  publication?: { stage: string; commit?: string };
  proposal?: FileChange[];
  summary?: string;
  context_files?: Array<{ path: string; size_bytes: number; sha256?: string }>;
  check_attempts?: CheckAttempt[];
  proposal_diff?: string;
  proposal_snapshot_digest?: string;
  proposal_normalizations?: Array<{ path: string; line: number; before: string; after: string }>;
  proposal_check?: {
    status: string;
    snapshotDigest: string;
    stdout: string;
    stderr: string;
    truncated: boolean;
    cleanupVerified?: boolean;
    exitCode?: number | null;
  };
  patch_diagnostic?: { code: string; path?: string; line?: number };
  error?: string;
  reopen_count?: number;
  draft?: {
    id: string;
    status: string;
    pr_url?: string | null;
    published_sha?: string | null;
    plan: {
      base_sha?: string;
      review_hash: string;
      branch: string;
      title: string;
      files: FileChange[];
    };
  };
  check?: {
    status: string;
    review_hash: string;
    check_type?: "syntax" | "node-test" | "forma";
    exitCode?: number | null;
    cleanupVerified?: boolean;
    stdout?: string;
    stderr?: string;
    truncated?: boolean;
    journal?: unknown;
    snapshotDigest?: string;
  };
  usage?: {
    input_tokens: number;
    output_tokens: number;
    unknown_attempts: number;
    known_costs: Array<{ currency: string; amount: number }>;
    owner_budget_connected: boolean;
  };
  log: Array<{ at: string; event: string }>;
};
type Edit = FileChange & { selected: boolean };
const labels: Record<string, string> = {
  running: "Чтение репозитория и подготовка изменений",
  proposed: "Изменения предложены",
  review: "Просмотр сохранён",
  checking: "Проверка выполняется",
  checked: "Проверка завершена",
  publishing: "Создание черновика PR",
  published: "Черновик PR создан",
  uncertain: "Результат отправки требует сверки",
  failed: "Операция завершилась ошибкой",
  cancelled: "Отменено"
};
const errors: Record<string, string> = {
  ...codePatchMessages,
  INVALID_INPUT:
    "Проверьте длину задачи и контекста (вместе до 8000 символов), репозиторий и подтверждение сокращённого описания.",
  OWNER_BUDGET_LIMIT:
    "Общий бюджет владельца не разрешает новый запрос. Проверьте расходы и удержанные резервы.",
  EXECUTION_CANCELLING: "Останавливаем проверку. Дождитесь подтверждения остановки контейнера.",
  POLICY_DENIED: "Политика проекта запрещает это действие на текущем уровне автономии.",
  UNAUTHORIZED: "Вход истёк. Войдите в Kosmora и обновите страницу.",
  PROJECT_NOT_FOUND: "Запрошенный проект недоступен владельцу. Выберите доступный проект явно.",
  RUN_NOT_FOUND:
    "Запрошенная задача недоступна в этом проекте. Выберите другую сохранённую задачу явно.",
  GITHUB_NOT_CONFIGURED: "GitHub ещё не подключён на сервере.",
  GITHUB_CONFLICT: "Ветка, коммит или Draft PR в GitHub расходятся с проверенной публикацией.",
  SOURCE_FILE_NOT_FOUND: "Файл недоступен на зафиксированном коммите.",
  CONTEXT_CONTENT_FORBIDDEN: "Содержимое файла исключено правилами доступа к исходникам.",
  TREE_LIMIT: "Полное дерево репозитория превышает предел чтения.",
  GITHUB_BASE_CHANGED: "Базовая ветка изменилась. Создайте новую задачу на актуальной версии.",
  EMERGENCY_STOP_ACTIVE: "Действие остановлено аварийным выключателем.",
  CHECK_PROPOSAL_CHANGED: "Проверка относится к прежнему предложению. Проверьте текущий diff.",
  CHECK_COMMAND_CHANGED: "Выбранная команда отличается от выполненной проверки.",
  CHECK_SNAPSHOT_MISMATCH:
    "Исполнитель вернул результат для другого снимка. Повторите проверку выбранного diff.",
  CHECK_RESULT_INVALID:
    "Исполнитель не подтвердил код завершения или вернул противоречивый результат. Повторите разрешённую проверку.",
  CODE_AGENT_EXECUTOR_UNAVAILABLE:
    "Изолированный исполнитель недоступен на сервере. Проверка не запускалась.",
  FORMA_EXECUTOR_UNAVAILABLE:
    "Исполнитель геометрии Forma не подключён. Выбранные файлы ещё не проверены.",
  FORMA_CHECK_REQUIRED:
    "Перед публикацией .forma выполните проверку «Геометрия Forma» для текущего diff.",
  REOPEN_DRAFT_EXISTS:
    "Задача уже имеет сохранённый просмотр публикации. Повторное открытие не создаёт второй путь публикации.",
  REOPEN_LIMIT: "Достигнут лимит повторных запусков подготовки правок (3). Создайте новую задачу.",
  WORKSPACE_BUSY: "Исполнитель занят другой задачей. Дождитесь завершения и повторите действие."
};
class ApiFailure extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
  }
}
async function api<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(65_000)
  }).catch(() => {
    throw new Error(
      "Нет ответа сервера. Обновите состояние операции; повторная отправка автоматически не выполняется."
    );
  });
  const data: unknown = await response.json().catch(() => {
    throw new Error("Ответ сервера не удалось прочитать. Обновите состояние операции.");
  });
  if (!response.ok) {
    const failure = data as { error?: { code?: string; message?: string } } | null;
    throw new ApiFailure(
      errors[failure?.error?.code ?? ""] ??
        failure?.error?.message ??
        "Операция отклонена сервером.",
      failure?.error?.code ?? "UNKNOWN"
    );
  }
  return data as T;
}
async function readRun(root: string, id: string): Promise<Run> {
  const value = await api<Run>(`${root}/${encodeURIComponent(id)}`);
  if (value.id !== id)
    throw new Error("Ответ не подтверждает запрошенную задачу. Другая задача не открыта.");
  return value;
}
function rememberRun(project: string, run?: string) {
  const url = new URL(window.location.href);
  if (project) url.searchParams.set("project", project);
  else url.searchParams.delete("project");
  if (run) url.searchParams.set("run", run);
  else url.searchParams.delete("run");
  if (url.href !== window.location.href) window.history.replaceState(null, "", url.href);
}
function publicationKey(project: string, run: string) {
  return `kosmora-code-publish:${project}:${run}`;
}
function rejectedApproval(value: Run, error: string): Run {
  const revoked = { ...value, error };
  delete revoked.publication_token;
  return revoked;
}
function failureMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Операция не завершена.";
}
const pendingPublications = new Set<string>();
function storedUncertainty(project: string, run: string): boolean {
  const key = publicationKey(project, run);
  if (pendingPublications.has(key)) return true;
  try {
    return localStorage.getItem(key) === "pending";
  } catch {
    return false;
  }
}
function markPublication(project: string, run: string, pending: boolean) {
  const key = publicationKey(project, run);
  if (pending) pendingPublications.add(key);
  else pendingPublications.delete(key);
  try {
    if (pending) localStorage.setItem(key, "pending");
    else localStorage.removeItem(key);
  } catch {
    /* In-memory guard remains active. */
  }
}

export default function CodeAgentPage() {
  const sidebarWidth = useSidebarWidth();
  const sidebarCollapse = useSidebarCollapse();
  const [mobileLayout, setMobileLayout] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setMobileLayout(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const sidebarHidden = mobileLayout ? !mobileOpen : sidebarCollapse.collapsed;
  const [projects, setProjects] = useState<Array<{ id: string; title: string }>>([]);
  const [connection, setConnection] = useState<{
    configured: boolean;
    repository: string;
    default_branch: string;
  } | null>(null);
  const [project, setProject] = useState("");
  const [branch, setBranch] = useState("");
  const [branches, setBranches] = useState<string[] | null>(null);
  const [branchNotice, setBranchNotice] = useState("");
  const [task, setTask] = useState("");
  const taskInputEdited = useRef(false);
  const [issueDraft, setIssueDraft] = useState<{
    project: string;
    repository: string;
    context: IssueContext;
  } | null>(null);
  const issueContext =
    issueDraft?.project === project && issueDraft.repository === connection?.repository
      ? issueDraft.context
      : null;
  const inputSize = issueInputSize(task, issueContext);
  const issueReady = !issueContext?.truncated || issueContext.truncation_approved;
  const projectAttempt = useRef<string | null>(null);
  const [paths, setPaths] = useState("");
  const [sourceSha, setSourceSha] = useState<string | null>(null);
  const sourcePaths = paths
    .split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
  const [runs, setRuns] = useState<Run[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [clarification, setClarification] = useState("");
  const [clarificationBusy, setClarificationBusy] = useState(false);
  const [edits, setEdits] = useState<Edit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkType, setCheckType] = useState("syntax");
  const [autoCheck, setAutoCheck] = useState(false);
  const [proofDirty, updateProofDirty] = useState(false);
  const [patchDraft, updatePatchDraft] = useState<string | null>(null);
  const patchTextDirty = patchDraft !== null;
  const localOmissions = edits.some(
    (file) =>
      !file.selected &&
      file.content !== run?.proposal?.find((item) => item.path === file.path)?.content
  );
  const editorDirty = useRef({ files: false, patch: false, omitted: false });
  const activeKey = useRef<string | null>(null);
  const { drafts, remember, unavailable: storageUnavailable } = useEditorDrafts();
  const currentKey = run ? draftKey(project, run) : null;
  const draftBasis = useRef<Pick<LocalCodeDraft, "identity" | "reviewHash"> | null>(null);
  const [restoredDiff, setRestoredDiff] = useState<string>();

  const [editorConflict, updateEditorConflict] = useState(false);
  const [serverVersion, setServerVersion] = useState<Run | null>(null);
  const observedEditorConflict = useRef(false);
  const [editorRevision, setEditorRevision] = useState(0);
  const confirmDiscard = useCodeEditorNavigationGuard(
    proofDirty || patchTextDirty || localOmissions
  );
  const invalidation = useRef<Promise<void> | null>(null);
  const editingInvalidated = useRef(false);
  const editorReviewHash = useRef<string | null>(null);
  const linkedRun = useRef<string | null>(null);
  const [checkApproved, setCheckApproved] = useState(false);
  const [publishApproved, setPublishApproved] = useState(false);
  const [unknownPublish, setUnknownPublish] = useState(false);
  const proposalIdentity = useRef("");
  const approvalIdentity = useRef("");
  const epoch = useRef(0);
  const activeRun = useRef<string | null>(null);
  const snapshotSequence = useRef(0);
  const acceptedSnapshot = useRef<CodeSnapshotStamp | null>(null);
  const requestBusy = useRef(false);
  const automaticReconciliations = useRef(new Set<string>());
  const createAttempt = useRef<{ signature: string; id: string } | null>(null);
  const root = `/api/v1/projects/${encodeURIComponent(project)}/code-agent`;

  function setProofDirty(dirty: boolean) {
    editorDirty.current.files = dirty;
    updateProofDirty(dirty);
  }
  function setPatchDraft(text: string | null) {
    editorDirty.current.patch = text !== null;
    updatePatchDraft(text);
  }

  function setEditorConflict(conflicted: boolean) {
    observedEditorConflict.current = conflicted;
    updateEditorConflict(conflicted);
    if (!conflicted) setServerVersion(null);
  }

  useLayoutEffect(() => {
    editorDirty.current.omitted = localOmissions;
    if (!run?.proposal?.length || run.id !== activeRun.current || currentKey !== activeKey.current)
      return;
    remember(
      currentKey,
      proofDirty || localOmissions || patchDraft !== null
        ? {
            identity: draftBasis.current?.identity ?? proposalIdentity.current,
            reviewHash: draftBasis.current
              ? draftBasis.current.reviewHash
              : editorReviewHash.current,
            edits,
            diff: patchDraft,
            filesDirty: proofDirty
          }
        : null
    );
  }, [currentKey, edits, localOmissions, patchDraft, proofDirty, remember, run]);

  function accept(value: Run, sequence: number, mode: EditorAction | "load" = "update"): boolean {
    const restore = mode === "load" || mode === "replace";
    const key = draftKey(project, value);
    if (
      (value.project_id !== undefined && value.project_id !== project) ||
      (value.id === activeRun.current && activeKey.current !== key)
    ) {
      // A stale tab must not copy its editor or approvals to another account.
      epoch.current++;
      activeRun.current = null;
      activeKey.current = null;
      acceptedSnapshot.current = null;
      setRun(null);
      setRuns([]);
      setEdits([]);
      setServerVersion(null);
      setProofDirty(false);
      setPatchDraft(null);
      setRestoredDiff(undefined);
      setCheckApproved(false);
      setPublishApproved(false);
      setUnknownPublish(false);
      clearTaskInput();
      setError("Доступ к задаче изменился. Обновите страницу для проверки проекта и репозитория.");
      return false;
    }
    if (!acceptsCodeSnapshot(acceptedSnapshot.current, value, sequence)) return false;
    acceptedSnapshot.current = {
      id: value.id,
      version: value.version ?? null,
      sequence: Math.max(sequence, acceptedSnapshot.current?.sequence ?? 0)
    };
    const identity = editorIdentity(value);
    // A worker can temporarily omit the proposal. Restore when it is available again.
    const saved =
      (mode === "load" || (mode === "update" && !run?.proposal?.length)) &&
      key &&
      value.proposal?.length
        ? drafts.get(key)
        : undefined;
    const reviewHash = value.draft?.plan.review_hash ?? null;
    if (mode === "review") {
      if (
        value.id !== activeRun.current ||
        identity !== proposalIdentity.current ||
        currentKey !== key ||
        !reviewHash ||
        !value.draft ||
        value.draft.plan.files.length !== selected.length ||
        !selected.every((edit) =>
          value.draft?.plan.files.some(
            (file) => file.path === edit.path && file.content === edit.content
          )
        )
      ) {
        throw new Error("Сервер не подтвердил выбранные изменения. Черновик оставлен в редакторе.");
      }
      editingInvalidated.current = false;
      editorReviewHash.current = reviewHash;
      draftBasis.current = null;
      setProofDirty(false);
    }
    if (
      !restore &&
      activeRun.current === value.id &&
      (proposalIdentity.current !== identity || editorReviewHash.current !== reviewHash) &&
      (editorDirty.current.files || editorDirty.current.patch || editorDirty.current.omitted)
    ) {
      // Keep the observed version watermark so even explicit reload cannot rewind it.
      setEditorConflict(true);
      setServerVersion(value);
      setCheckApproved(false);
      setPublishApproved(false);
      throw new Error(
        "Предложение на сервере изменилось. Ваши несохранённые правки оставлены в редакторе. Чтобы перейти к новой версии, нажмите «Загрузить сохранённые правки»."
      );
    }
    setRun(value);
    activeRun.current = value.id;
    activeKey.current = key;
    setRuns((current) => [value, ...current.filter((item) => item.id !== value.id)]);
    const approvalVersion = JSON.stringify([identity, reviewHash, value.publication_token]);
    if (approvalIdentity.current !== approvalVersion) {
      approvalIdentity.current = approvalVersion;
      setCheckApproved(false);
      setPublishApproved(false);
    }
    if (
      restore ||
      saved ||
      proposalIdentity.current !== identity ||
      editorReviewHash.current !== reviewHash
    ) {
      if (restore && value.check?.check_type) setCheckType(value.check.check_type);
      setEditorConflict(false);
      setEditorRevision((version) => version + 1);
      editingInvalidated.current = false;
      editorReviewHash.current = value.draft?.plan.review_hash ?? null;
      draftBasis.current = saved
        ? { identity: saved.identity, reviewHash: saved.reviewHash }
        : null;
      invalidation.current = null;
      setProofDirty(saved?.filesDirty ?? false);
      setPatchDraft(saved?.diff ?? null);
      setRestoredDiff(saved?.diff ?? undefined);
      proposalIdentity.current = identity;
      const selected = value.draft?.plan.files;
      setEdits(
        saved?.edits ??
          (value.proposal ?? []).map((file) => ({
            ...file,
            content: selected?.find((item) => item.path === file.path)?.content ?? file.content,
            selected: !selected || selected.some((item) => item.path === file.path)
          }))
      );
      setCheckApproved(false);
      setPublishApproved(false);
      setUnknownPublish(storedUncertainty(project, value.id));
      if (
        saved &&
        (saved.identity !== identity ||
          saved.reviewHash !== reviewHash ||
          saved.edits.length !== value.proposal?.length ||
          saved.edits.some(
            (file, i) =>
              file.path !== value.proposal?.[i]?.path || file.before !== value.proposal?.[i]?.before
          ) ||
          !["proposed", "review", "checked", "failed"].includes(value.status))
      ) {
        setEditorConflict(true);
        setServerVersion(value);
      }
    }
    if (value.status === "published" || value.error === "GITHUB_BASE_CHANGED") {
      markPublication(project, value.id, false);
      setUnknownPublish(false);
    }
    return true;
  }

  useEffect(() => {
    let alive = true;
    void Promise.all([
      api<{ items: typeof projects }>("/api/v1/projects"),
      api<NonNullable<typeof connection>>("/api/v1/github/status")
    ])
      .then(([list, status]) => {
        if (!alive) return;
        setProjects(list.items);
        setConnection(status);
        setBranch(status.default_branch ?? "main");
        const query = new URLSearchParams(window.location.search);
        linkedRun.current = query.get("run");
        const requestedProject = query.get("project");
        const selectedProject = requestedProject
          ? list.items.find((item) => item.id === requestedProject)?.id
          : list.items[0]?.id;
        if (requestedProject && !selectedProject) {
          linkedRun.current = null;
          setError(errors.PROJECT_NOT_FOUND!);
          setProject("");
          return;
        }
        setProject(selectedProject ?? "");
      })
      .catch((reason: unknown) => {
        if (alive) setError(failureMessage(reason));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const requestEpoch = ++epoch.current;
    activeRun.current = null;
    activeKey.current = null;
    acceptedSnapshot.current = null;
    setEditorConflict(false);
    proposalIdentity.current = "";
    approvalIdentity.current = "";
    setRun(null);
    setRuns([]);
    setEdits([]);
    setProofDirty(false);
    setPatchDraft(null);
    setRestoredDiff(undefined);
    draftBasis.current = null;
    setUnknownPublish(false);
    setCheckApproved(false);
    setPublishApproved(false);
    if (!project) return;
    const sequence = ++snapshotSequence.current;
    void api<{ items: Run[] }>(root)
      .then(async (list) => {
        if (epoch.current !== requestEpoch) return;
        setRuns(list.items);
        const wanted = linkedRun.current;
        let desired = wanted ? list.items.find((item) => item.id === wanted) : list.items[0];
        if (wanted && !desired) desired = await readRun(root, wanted);
        if (epoch.current !== requestEpoch) return;
        if (wanted && (!desired || desired.id !== wanted))
          throw new Error("Ответ не подтверждает запрошенную задачу. Другая задача не открыта.");
        if (desired) accept(desired, sequence, "load");
        linkedRun.current = null;
      })
      .catch((reason: unknown) => {
        if (epoch.current === requestEpoch) setError(failureMessage(reason));
      });
  }, [project]); // Project scope changes invalidate all outstanding reads.

  useEffect(() => {
    if (editorConflict || !run || !["running", "checking", "publishing"].includes(run.status))
      return;
    let alive = true;
    const requestEpoch = epoch.current;
    const id = run.id;
    const timer = setInterval(() => {
      if (requestBusy.current) return;
      const sequence = ++snapshotSequence.current;
      void readRun(root, id)
        .then((value) => {
          if (alive && epoch.current === requestEpoch && activeRun.current === id)
            accept(value, sequence);
        })
        .catch((reason: unknown) => {
          if (alive && epoch.current === requestEpoch && activeRun.current === id)
            setError(failureMessage(reason));
        });
    }, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [project, run?.id, run?.status, editorConflict]);

  function confirmProjectChange() {
    return (
      confirmDiscard() &&
      (!taskInputEdited.current ||
        editorDirty.current.files ||
        editorDirty.current.patch ||
        window.confirm("Очистить черновик задания при переходе в другой проект?"))
    );
  }

  function clearTaskInput() {
    taskInputEdited.current = false;
    setTask("");
    setPaths("");
    setSourceSha(null);
    setBranch(connection?.default_branch ?? "");
    setIssueDraft(null);
    setAutoCheck(false);
    createAttempt.current = null;
  }

  async function createProject() {
    if (requestBusy.current || !confirmProjectChange()) return;
    epoch.current++;
    linkedRun.current = null;
    requestBusy.current = true;
    setBusy(true);
    setError(null);
    projectAttempt.current ??= crypto.randomUUID();
    try {
      const result = await api<{ project: { id: string; title: string } }>(
        "/api/v1/code-projects",
        {
          client_project_id: projectAttempt.current,
          title: "Code-проект",
          approve_local_execution: true
        }
      );
      setProjects((current) => [
        ...current.filter((p) => p.id !== result.project.id),
        result.project
      ]);
      clearTaskInput();
      remember(currentKey, null);
      setProject(result.project.id);
      rememberRun(result.project.id);
      projectAttempt.current = null;
    } catch (reason) {
      setError(failureMessage(reason));
    } finally {
      requestBusy.current = false;
      setBusy(false);
    }
  }

  async function action(operation: () => Promise<Run>, mode: EditorAction = "update") {
    const replacesEditor = mode === "replace";
    if (requestBusy.current || (replacesEditor && !confirmDiscard())) return;
    if (replacesEditor) {
      epoch.current++;
      linkedRun.current = null;
    }
    requestBusy.current = true;
    const actionEpoch = epoch.current;
    const sequence = ++snapshotSequence.current;
    setBusy(true);
    setError(null);
    try {
      const value = await operation();
      if (epoch.current !== actionEpoch) return;
      if (!accept(value, sequence, mode)) {
        if (epoch.current !== actionEpoch) return;
        setError("Получено устаревшее состояние задачи. Показана последняя принятая версия.");
        return;
      }
      if (replacesEditor) {
        remember(currentKey, null);
        rememberRun(project, value.id);
      }
      if (mode === "reconcile" && !["uncertain", "publishing"].includes(value.status)) {
        markPublication(project, value.id, false);
        setUnknownPublish(false);
      }
      setCheckApproved(false);
      setPublishApproved(false);
    } catch (reason) {
      if (epoch.current === actionEpoch)
        setError(reason instanceof Error ? reason.message : "Операция не завершена.");
    } finally {
      requestBusy.current = false;
      setBusy(false);
    }
  }

  function cancelRun(id: string) {
    if (activeRun.current !== id) return;
    void action(() => api<Run>(`${root}/${encodeURIComponent(id)}/cancel`, {}));
  }

  useEffect(() => {
    if (!run || run.status !== "uncertain" || busy || requestBusy.current || editorConflict) return;
    const id = run.id;
    if (activeRun.current !== id) return;
    const key = JSON.stringify([project, id, run.publication_token ?? null]);
    if (automaticReconciliations.current.has(key)) return;
    automaticReconciliations.current.add(key);
    void action(async () => {
      const recovered = await api<Run>(`${root}/${encodeURIComponent(id)}/reconcile`, {});
      if (recovered.id !== id) throw new Error("Ответ сверки не подтверждает выбранную задачу.");
      return recovered;
    }, "reconcile");
  }, [project, run?.id, run?.status, run?.publication_token, busy, editorConflict]);

  const selected = edits.filter((file) => file.selected);
  const diffPreview = useMemo(
    () => codeAgentUnifiedDiff(edits.filter((file) => file.selected)),
    [edits]
  );
  const review = run?.draft?.plan;
  const matchesReview =
    !!review &&
    selected.length === review.files.length &&
    selected.every((file) =>
      review.files.some((item) => item.path === file.path && item.content === file.content)
    );
  const baseChanged =
    run?.error === "GITHUB_BASE_CHANGED" ||
    (!!review?.base_sha && review.base_sha !== run?.base_sha) ||
    (!!run?.expected_base_sha && !!run.base_sha && run.expected_base_sha !== run.base_sha);
  const checkingPassed =
    !editorConflict &&
    !baseChanged &&
    !proofDirty &&
    !patchTextDirty &&
    run?.status === "checked" &&
    !!run.publication_token &&
    hasVerifiedCodeCheck(run.check) &&
    !!run.check &&
    run.check.check_type === checkType &&
    run.check.review_hash === review?.review_hash &&
    matchesReview;
  const editable =
    !baseChanged &&
    !!run &&
    ["proposed", "review", "checked", "failed"].includes(run.status) &&
    !unknownPublish &&
    !editorConflict &&
    !busy;
  const needsReconciliation =
    !!run && (unknownPublish || ["uncertain", "publishing"].includes(run.status));
  function invalidateProof(): Promise<void> {
    setProofDirty(true);
    setCheckApproved(false);
    setPublishApproved(false);
    if (editingInvalidated.current) return invalidation.current ?? Promise.resolve();
    if (!run?.proposal_hash) return Promise.resolve();
    editingInvalidated.current = true;
    const id = run.id,
      requestEpoch = epoch.current;
    const sequence = ++snapshotSequence.current;
    const pending = api<Run>(`${root}/${encodeURIComponent(id)}/invalidate-review`, {
      proposal_hash: run.proposal_hash,
      expected_review_hash: editorReviewHash.current
    })
      .then((value) => {
        if (epoch.current === requestEpoch && activeRun.current === id) accept(value, sequence);
      })
      .catch((e: unknown) => {
        if (epoch.current === requestEpoch && activeRun.current === id) {
          editingInvalidated.current = false;
          setError(e instanceof Error ? e.message : "Не удалось отменить старую проверку.");
        }
        throw e;
      })
      .finally(() => {
        if (invalidation.current === pending) invalidation.current = null;
      });
    invalidation.current = pending;
    return pending;
  }
  function applyPreview(preview: CodePatchPreview) {
    setPatchDraft(null);
    setEdits((current) =>
      current.map((file) => {
        const changed = preview.files.find((f) => f.path === file.path);
        return changed
          ? { ...file, content: changed.content, selected: true }
          : { ...file, selected: false };
      })
    );
    setProofDirty(true);
    setCheckApproved(false);
    setPublishApproved(false);
  }
  function edit(index: number, update: Partial<Edit>) {
    void invalidateProof().catch(() => undefined);
    setEdits((current) => current.map((file, i) => (i === index ? { ...file, ...update } : file)));
    setCheckApproved(false);
    setPublishApproved(false);
  }

  function selectCodeProject(id: string) {
    if (busy || id === project || !confirmProjectChange()) return;
    remember(currentKey, null);
    epoch.current++;
    linkedRun.current = null;
    clearTaskInput();
    setError(null);
    rememberRun(id);
    setProject(id);
    setMobileOpen(false);
  }

  async function selectCodeSession(id: string) {
    if (!runs.some((item) => item.id === id) || id === activeRun.current || requestBusy.current)
      return;
    const requestEpoch = ++epoch.current;
    const sequence = ++snapshotSequence.current;
    setError(null);
    try {
      const current = await readRun(root, id);
      if (epoch.current !== requestEpoch) return;
      if (!accept(current, sequence, "load")) return;
      linkedRun.current = null;
      rememberRun(project, id);
      setMobileOpen(false);
    } catch (reason) {
      if (epoch.current === requestEpoch) setError(failureMessage(reason));
    }
  }

  return (
    <div
      className={`${styles.shell}${sidebarHidden ? ` ${styles.shellCollapsed}` : ""}`}
      style={{ "--sidebar-width": `${sidebarWidth.width}px` } as CSSProperties}
    >
      {mobileLayout && !sidebarHidden && (
        <button
          type="button"
          className={styles.backdrop}
          aria-label="Закрыть навигацию Koscode"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside
        className={styles.sidebar}
        aria-label="Рабочее пространство Koscode"
        inert={sidebarHidden}
        aria-hidden={sidebarHidden}
      >
        <SidebarResize width={sidebarWidth.width} onChange={sidebarWidth.setWidth} />
        <div className={styles.sidebarBrand}>
          <WorkspaceModeMenu
            surface="code"
            onNavigate={(surface) => {
              if (!confirmDiscard()) return;
              window.location.assign(
                surface === "code"
                  ? "/?mode=coscode&space=coscode"
                  : surface === "manager"
                    ? "/"
                    : surface === "work"
                      ? "/?mode=work&space=kosmora"
                      : `/?surface=${surface}`
              );
            }}
          />
          {mobileLayout && (
            <button
              type="button"
              className={styles.mobileClose}
              aria-label="Скрыть навигацию Koscode"
              onClick={() => setMobileOpen(false)}
            >
              <WorkspaceIcon name="panel-close" />
            </button>
          )}
        </div>
        <button
          type="button"
          className="k-stars"
          onClick={() => {
            if (confirmDiscard()) window.location.assign("/?surface=multi-agent");
          }}
        >
          <Companion />
          Stars
          <WorkspaceIcon name="multi-agent" />
        </button>
        <KoscodeNavigation
          projects={projects}
          sessions={runs.map((item) => ({
            id: item.id,
            title: item.task,
            projectId: project,
            status: item.status
          }))}
          selectedProjectId={project}
          selectedSessionId={run?.id ?? null}
          loadedProjectIds={[project]}
          disabled={busy}
          newLabel="Новая задача"
          repository={connection?.configured ? connection.repository : ""}
          branch={branch}
          onSelectProject={selectCodeProject}
          onSelectSession={(id) => void selectCodeSession(id)}
          onNewSession={(projectId) => {
            if (projectId && projectId !== project) selectCodeProject(projectId);
            setMobileOpen(false);
            document.getElementById("koscode-task-input")?.focus();
            document
              .getElementById("koscode-task-input")
              ?.scrollIntoView({ block: "center", behavior: "smooth" });
          }}
          onCreateProject={() => void createProject()}
          createProjectDisabled={!connection?.configured}
          onNavigate={(event) => {
            if (!confirmDiscard()) event.preventDefault();
          }}
        />
        <AccountMenu
          onSettings={(tab) => {
            if (confirmDiscard()) window.location.assign("/?surface=settings&tab=" + tab);
          }}
        />
      </aside>
      <main className={styles.page}>
        <header className={styles.header}>
          <button
            type="button"
            className={styles.sidebarToggle}
            title={sidebarHidden ? "Показать боковую панель" : "Скрыть боковую панель"}
            aria-label={sidebarHidden ? "Развернуть боковую панель" : "Свернуть боковую панель"}
            aria-expanded={!sidebarHidden}
            onClick={() => {
              if (mobileLayout) setMobileOpen((value) => !value);
              else sidebarCollapse.toggle();
            }}
          >
            <WorkspaceIcon name={sidebarHidden ? "panel-open" : "panel-close"} />
          </button>
          <div>
            <p className={styles.eyebrow}>
              Koscode <span aria-hidden="true">/</span>{" "}
              {projects.find((item) => item.id === project)?.title ?? "Рабочая область"}
            </p>
            <h1 title={run?.task}>{run ? run.task : "Новая задача"}</h1>
          </div>
          <Link
            href="/github"
            onNavigate={(event) => {
              if (!confirmDiscard()) event.preventDefault();
            }}
          >
            <WorkspaceIcon name="branch" /> GitHub
          </Link>
        </header>
        <div className={styles.contextBar}>
          <span title="Выбранная базовая ветка">
            <WorkspaceIcon name="branch" />
            {branch || "Ветка не выбрана"}
          </span>
          {runs.length > 0 && (
            <label className={styles.sessionPicker}>
              Сохранённые задачи
              <select
                value={run?.id ?? ""}
                disabled={busy}
                onChange={(event) => {
                  void selectCodeSession(event.target.value);
                }}
              >
                {!run && <option value="">Выберите сохранённую задачу</option>}
                {runs.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.task.slice(0, 90)} — {labels[item.status] ?? item.status}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className={styles.workbench}>
          <div className={styles.taskColumn}>
            {error && (
              <p className={styles.notice} role="alert">
                {error}
              </p>
            )}
            <section className={styles.panel} aria-label="Новая задача">
              <h2 className={styles.panelHeading}>
                <WorkspaceIcon name="code" />
                Задание
              </h2>
              <div className={styles.fields}>
                <label>
                  Проект
                  <select
                    value={project}
                    disabled={busy}
                    onChange={(event) => selectCodeProject(event.target.value)}
                  >
                    <option value="">Выберите проект</option>
                    {projects.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Разрешённый репозиторий
                  <input readOnly value={connection?.repository ?? ""} />
                </label>
                <label>
                  Базовая ветка
                  <input
                    value={branch}
                    list="code-agent-branches"
                    onChange={(event) => {
                      taskInputEdited.current = true;
                      const next = event.target.value;
                      if (next.trim() !== branch.trim()) setSourceSha(null);
                      setBranch(next);
                    }}
                  />
                  <datalist id="code-agent-branches">
                    {branches?.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>
                <button
                  type="button"
                  disabled={busy || !connection?.configured}
                  onClick={() => {
                    setBranchNotice("");
                    void api<{ items: Array<{ name: string }>; next_page: number | null }>(
                      "/api/v1/github/branches"
                    )
                      .then((result) => {
                        setBranches(result.items.map(({ name }) => name));
                        setBranchNotice(
                          result.next_page
                            ? "Показаны первые 100 веток. Остальные можно ввести вручную."
                            : `Веток в списке: ${result.items.length}.`
                        );
                      })
                      .catch(() => {
                        setBranches(null);
                        setBranchNotice(
                          "Не удалось загрузить ветки. Имя ветки можно ввести вручную."
                        );
                      });
                  }}
                >
                  Загрузить список веток
                </button>
                {branchNotice && <p role="status">{branchNotice}</p>}
              </div>
              <button
                disabled={busy || !connection?.configured}
                onClick={() => void createProject()}
              >
                Новый Code-проект
              </button>
              <p className={styles.muted}>
                Новый Code-проект разрешает локальную работу уровня A2. Создание ветки и PR
                подтверждается отдельно.
              </p>
              {connection && !connection.configured && (
                <p role="status">Для этой задачи нужно серверное подключение GitHub.</p>
              )}
              {project && connection?.configured && (
                <GithubIssuesPicker
                  key={`${project}:${connection.repository}`}
                  project={project}
                  repository={connection.repository}
                  disabled={busy}
                  onPrepare={({ task, context }) => {
                    taskInputEdited.current = true;
                    setTask(task);
                    setIssueDraft({ project, repository: connection.repository, context });
                    setAutoCheck(false);
                    setCheckApproved(false);
                    setPublishApproved(false);
                    createAttempt.current = null;
                  }}
                />
              )}
              <label>
                Задача
                <textarea
                  id="koscode-task-input"
                  aria-label="Задача"
                  maxLength={8000}
                  rows={3}
                  value={task}
                  onChange={(event) => {
                    taskInputEdited.current = true;
                    setTask(event.target.value);
                  }}
                  placeholder="Исправь баг: опиши ожидаемое поведение и как воспроизвести ошибку"
                />
              </label>
              <VoiceComposer
                key={JSON.stringify([project, branch, run?.id])}
                disabled={busy || !project || !connection?.configured}
                onInsert={(text) => {
                  taskInputEdited.current = true;
                  setTask((current) => `${current ? current + " " : ""}${text}`.slice(0, 8000));
                }}
              />
              {issueContext && (
                <GithubIssueContextEditor
                  task={task}
                  context={issueContext}
                  disabled={busy}
                  onChange={(context) => {
                    taskInputEdited.current = true;
                    setIssueDraft(
                      context && connection
                        ? { project, repository: connection.repository, context }
                        : null
                    );
                  }}
                />
              )}
              {inputSize > 8000 && (
                <p role="alert">
                  Задача с контекстом превышает 8000 символов. Сократите её перед запуском.
                </p>
              )}
              {project && connection?.configured && branch.trim() && (
                <CodeRepositoryContext
                  key={JSON.stringify([project, connection.repository, branch.trim()])}
                  root={root}
                  repository={connection.repository}
                  branch={branch.trim()}
                  paths={sourcePaths}
                  disabled={busy}
                  get={api}
                  onPin={setSourceSha}
                  onAdd={(path) => {
                    taskInputEdited.current = true;
                    setPaths([...sourcePaths, path].join("\n"));
                  }}
                />
              )}
              <label>
                Файлы для чтения (необязательно, один путь на строку)
                <textarea
                  rows={2}
                  value={paths}
                  onChange={(event) => {
                    taskInputEdited.current = true;
                    setPaths(event.target.value);
                  }}
                  placeholder="src/example.js"
                />
              </label>
              <p className={styles.muted}>
                Агент читает только подключённый репозиторий. Публикация и запуск проверки требуют
                отдельного подтверждения.
              </p>
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={autoCheck}
                  disabled={busy}
                  onChange={(event) => setAutoCheck(event.target.checked)}
                />{" "}
                Разрешаю после предложения автоматически выполнить выбранную ниже проверку для
                точного снимка без сети
              </label>
              {autoCheck && (
                <label>
                  Автоматическая проверка
                  <select
                    value={checkType}
                    disabled={busy}
                    onChange={(event) => setCheckType(event.target.value)}
                  >
                    <option value="syntax">Синтаксис Node.js</option>
                    <option value="node-test">Тесты Node.js</option>
                    <option value="forma">Геометрия Forma (локально)</option>
                  </select>
                </label>
              )}
              <button
                className={styles.primary}
                disabled={
                  busy ||
                  !project ||
                  !connection?.configured ||
                  !task.trim() ||
                  !branch.trim() ||
                  inputSize > 8000 ||
                  !issueReady
                }
                onClick={() =>
                  void action(async () => {
                    const input = {
                      task: task.trim(),
                      ...(issueContext ? { issue_context: issueContext } : {}),
                      base_branch: branch.trim(),
                      ...(autoCheck ? { auto_check: { check: checkType, approve: true } } : {}),
                      ...(sourceSha ? { expected_base_sha: sourceSha } : {}),
                      ...(sourcePaths.length ? { files: sourcePaths } : {})
                    };
                    const signature = JSON.stringify([project, input]);
                    if (createAttempt.current?.signature !== signature)
                      createAttempt.current = { signature, id: crypto.randomUUID() };
                    taskInputEdited.current = false;
                    const id = createAttempt.current.id;
                    let value: Run;
                    try {
                      value = await api<Run>(root, { ...input, client_request_id: id });
                    } catch (cause) {
                      try {
                        value = await api<Run>(root + "/by-request/" + encodeURIComponent(id));
                      } catch {
                        taskInputEdited.current = true;
                        throw cause;
                      }
                    }
                    createAttempt.current = null;
                    return value;
                  }, "replace")
                }
              >
                {autoCheck ? "Предложить и проверить исправление" : "Предложить исправление"}
              </button>
            </section>
          </div>
          <div className={styles.resultColumn}>
            <div className={styles.resultHeading}>
              <WorkspaceIcon name="files" />
              Изменения и проверки
            </div>
            {connection?.configured && <GithubRunMonitor key={connection.repository} />}
            {!run && (
              <div className={styles.emptyWorkspace}>
                <WorkspaceIcon name="code" />
                <h2>Место для вашей следующей идеи</h2>
                <p>Опишите задачу. Здесь появятся файлы, изменения и результаты проверок.</p>
              </div>
            )}
            {run && (
              <>
                <section className={styles.panel} aria-label="Состояние задачи">
                  <div className={styles.row}>
                    <div>
                      <h2>Состояние задачи</h2>
                      <p role="status">{labels[run.status] ?? run.status}</p>
                      {run.log?.length > 1 && (
                        <TaskRuntimeInterval
                          start={run.log[0]?.at}
                          end={run.log.at(-1)?.at}
                          label="Интервал событий задачи"
                        />
                      )}
                    </div>
                    <button
                      disabled={busy}
                      onClick={() => void action(() => readRun(root, run.id))}
                    >
                      Обновить состояние
                    </button>
                    <button
                      disabled={
                        busy ||
                        unknownPublish ||
                        !run.proposal ||
                        (!editable && !editorConflict && !baseChanged)
                      }
                      onClick={() => void action(() => readRun(root, run.id), "replace")}
                    >
                      Загрузить сохранённые правки
                    </button>
                    {run.status === "running" && (
                      <div>
                        <label>
                          Уточнить текущую задачу
                          <textarea
                            value={clarification}
                            maxLength={2000}
                            onChange={(event) => setClarification(event.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          disabled={clarificationBusy || !clarification.trim()}
                          onClick={() => {
                            const id = run.id;
                            const value = clarification.trim();
                            setClarificationBusy(true);
                            void api<Run>(`${root}/${encodeURIComponent(id)}/clarify`, {
                              client_request_id: crypto.randomUUID(),
                              text: value
                            })
                              .then(() => {
                                if (activeRun.current === id)
                                  setClarification((current) =>
                                    current.trim() === value ? "" : current
                                  );
                              })
                              .catch((cause) => {
                                if (activeRun.current === id)
                                  setError(
                                    cause instanceof Error ? cause.message : "Уточнение не принято"
                                  );
                              })
                              .finally(() => setClarificationBusy(false));
                          }}
                        >
                          Передать уточнение
                        </button>
                        <small>
                          Учитывается на следующей безопасной границе запроса модели. Дополнительный
                          запрос может расходовать токены.
                        </small>
                      </div>
                    )}
                    {Boolean(run.clarifications?.length) && (
                      <small>
                        Уточнений: {run.clarifications?.length} · передано в контекст:{" "}
                        {run.applied_clarification_count ?? 0}
                      </small>
                    )}
                    {["running", "checking"].includes(run.status) && (
                      <>
                        <button disabled={busy} onClick={() => cancelRun(run.id)}>
                          Отменить операцию
                        </button>
                        <VoiceComposer
                          key={JSON.stringify([project, run.id])}
                          disabled={busy}
                          onCancelWork={() => cancelRun(run.id)}
                        />
                      </>
                    )}
                    {["cancelled", "failed"].includes(run.status) &&
                      run.error !== "GITHUB_BASE_CHANGED" &&
                      !run.draft && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void action(() =>
                              api<Run>(`${root}/${encodeURIComponent(run.id)}/reopen`, {})
                            )
                          }
                        >
                          {run.proposal
                            ? "Открыть задачу для правок"
                            : "Повторить запуск подготовки"}
                        </button>
                      )}
                  </div>
                  <p className={styles.muted}>
                    Основа: {run.base_branch} ·{" "}
                    {run.base_sha || run.expected_base_sha || "ожидает чтения"}
                  </p>
                  {run.repository && <p className={styles.muted}>Репозиторий {run.repository}</p>}
                  <details>
                    <summary>План работы</summary>
                    <ol>
                      <li>
                        Прочитать исходники{" "}
                        {run.base_sha ? "· коммит зафиксирован" : "· ожидает чтения"}
                      </li>
                      <li>
                        Подготовить правки{" "}
                        {run.proposal
                          ? `· предложено файлов: ${run.proposal.length}`
                          : "· ожидает результата"}
                      </li>
                      <li>
                        Выбрать файлы и сохранить diff{" "}
                        {review
                          ? `· сохранено файлов: ${review.files.length}`
                          : "· ожидает владельца"}
                      </li>
                      <li>
                        Проверить сохранённый diff{" "}
                        {run.status === "checking"
                          ? "· выполняется"
                          : run.status === "published" || checkingPassed
                            ? "· подтверждено"
                            : run.check?.status === "failed" &&
                                !proofDirty &&
                                !patchTextDirty &&
                                matchesReview
                              ? "· ошибка, доступен вывод"
                              : "· требуется результат для текущей версии"}
                      </li>
                      <li>
                        Подтвердить Draft PR{" "}
                        {run.status === "published"
                          ? "· создан"
                          : needsReconciliation
                            ? "· требуется сверка"
                            : checkingPassed
                              ? "· ожидает владельца"
                              : "· после успешной проверки"}
                      </li>
                    </ol>
                  </details>
                  {run.summary && <p>{run.summary}</p>}
                  {!!run.context_files?.length && (
                    <details>
                      <summary>Прочитанный контекст: {run.context_files.length} файлов</summary>
                      <ul>
                        {run.context_files.map((file) => (
                          <li key={file.path}>
                            <code>{file.path}</code> · {file.size_bytes} байт
                            {file.sha256 && (
                              <>
                                {" "}
                                · SHA-256 <code>{file.sha256}</code>
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {run.usage && (
                    <p className={styles.muted}>
                      Учтённые токены: {run.usage.input_tokens} входящих / {run.usage.output_tokens}{" "}
                      исходящих.
                      {run.usage.known_costs.map(
                        (cost) => ` Расход: ${cost.amount} ${cost.currency}.`
                      )}
                      {run.usage.unknown_attempts > 0 &&
                        ` Расход не подтверждён для ${run.usage.unknown_attempts} запросов; резерв сохраняется при подключённом общем бюджете.`}
                      {!run.usage.owner_budget_connected &&
                        " Общий бюджет владельца пока не подключён."}
                    </p>
                  )}
                  {baseChanged && run.error !== "GITHUB_BASE_CHANGED" && (
                    <p role="alert">{errors.GITHUB_BASE_CHANGED}</p>
                  )}
                  {run.error && (
                    <p role="alert">
                      {errors[run.error] ?? run.error}
                      {run.patch_diagnostic?.path
                        ? ` Файл: ${run.patch_diagnostic.path}, строка diff: ${run.patch_diagnostic.line ?? "—"}.`
                        : ""}
                    </p>
                  )}
                  {run.proposal_snapshot_digest && (
                    <p className={styles.muted}>
                      Исходный снимок: <code>{run.proposal_snapshot_digest}</code>
                    </p>
                  )}
                  {!!run.proposal_normalizations?.length && (
                    <details>
                      <summary>
                        Безопасно исправлены счётчики hunk: {run.proposal_normalizations.length}
                      </summary>
                      <pre>
                        {run.proposal_normalizations
                          .map((n) => `${n.path}:${n.line}\n${n.before}\n${n.after}`)
                          .join("\n")}
                      </pre>
                      <p>Пути, позиции и строки файлов не изменялись при нормализации.</p>
                    </details>
                  )}
                  {run.proposal_check && (
                    <div aria-label="Автоматическая проверка предложения">
                      <p role="status">
                        {hasVerifiedCodeCheck(run.proposal_check)
                          ? "Автоматическая проверка успешна; публикация ожидает review владельца."
                          : run.proposal_check.status === "unavailable"
                            ? "Executor недоступен. Можно повторить выбранную проверку без модели."
                            : run.proposal_check.status === "timed_out"
                              ? "Превышен лимит времени. Можно повторить проверку."
                              : run.proposal_check.status === "cancelled"
                                ? "Проверка отменена."
                                : "Проверка не подтвердила исправление."}
                      </p>
                      <p>
                        Проверенный снимок: <code>{run.proposal_check.snapshotDigest}</code>
                      </p>
                      <CodeCheckEvidence check={run.proposal_check} />
                      <TerminalOutput
                        stdout={run.proposal_check.stdout}
                        stderr={run.proposal_check.stderr}
                        status={
                          run.proposal_check.status === "passed" &&
                          !hasVerifiedCodeCheck(run.proposal_check)
                            ? "unverified"
                            : run.proposal_check.status
                        }
                        truncated={run.proposal_check.truncated}
                      />
                    </div>
                  )}
                  {run.proposal && !run.draft && editable && (
                    <div>
                      <label>
                        Проверка предложения
                        <select
                          value={checkType}
                          disabled={busy || proofDirty}
                          onChange={(event) => {
                            setCheckType(event.target.value);
                            setCheckApproved(false);
                          }}
                        >
                          <option value="syntax">Синтаксис Node.js</option>
                          <option value="node-test">Тесты Node.js</option>
                          <option value="forma">Геометрия Forma (локально)</option>
                        </select>
                      </label>
                      <label className={styles.checkbox}>
                        <input
                          type="checkbox"
                          checked={checkApproved}
                          disabled={busy || proofDirty}
                          onChange={(event) => setCheckApproved(event.target.checked)}
                        />
                        Разрешаю проверку исходного предложения на точном снимке
                      </label>
                      <button
                        disabled={busy || proofDirty || !checkApproved}
                        onClick={() =>
                          void action(() =>
                            api<Run>(`${root}/${encodeURIComponent(run.id)}/proposal-check`, {
                              proposal_hash: run.proposal_hash,
                              check: checkType,
                              approve: true
                            })
                          )
                        }
                      >
                        {run.proposal_check
                          ? "Повторить выбранную проверку без модели"
                          : "Проверить предложение без модели"}
                      </button>
                      {proofDirty && (
                        <p>
                          Правки изменены. Сохраните просмотр, затем проверьте выбранные изменения.
                        </p>
                      )}
                    </div>
                  )}
                </section>

                {edits.length > 0 && (
                  <section className={styles.panel} aria-label="Просмотр изменений">
                    <h2>1. Выберите изменения</h2>
                    {patchTextDirty && (
                      <p role="status">
                        Текст diff ещё не перенесён в выбранные изменения. Проверьте применимость
                        или отмените правки diff. При сохранении выбранных файлов этот черновик
                        останется в редакторе.
                      </p>
                    )}
                    {editorConflict ? (
                      <div className={styles.notice} role="status">
                        <strong>Есть другая версия правок</strong>
                        <p>
                          Ваш черновик открыт только для чтения. Скопируйте нужные изменения, затем
                          нажмите «Загрузить сохранённые правки» и заново проверьте результат.
                        </p>
                        {serverVersion && (
                          <details>
                            <summary>Сравнить с сохранённой версией</summary>
                            <p>
                              Основа на сервере · <code>{serverVersion.base_sha}</code>
                            </p>
                            {(serverVersion.draft?.plan.files ?? serverVersion.proposal ?? []).map(
                              (file) => (
                                <div key={file.path}>
                                  <code>{file.path}</code>
                                  <pre>{file.content}</pre>
                                </div>
                              )
                            )}
                          </details>
                        )}
                      </div>
                    ) : (
                      (proofDirty || localOmissions || patchTextDirty) && (
                        <p role="status">
                          {proofDirty
                            ? "Правки ещё не сохранены. "
                            : localOmissions &&
                              "Правки невыбранных файлов остались только в этой вкладке. "}
                          {storageUnavailable || !currentKey
                            ? "Восстановление после перезагрузки недоступно. Скопируйте правки перед выходом."
                            : "Черновик доступен после перезагрузки этой вкладки."}
                        </p>
                      )
                    )}
                    {!editorConflict && !baseChanged && (
                      <p className={styles.muted}>
                        Снимите выбор с ненужных файлов. Можно изменить итоговый текст, чтобы
                        принять отдельные изменения. Затем сохраните просмотр.
                      </p>
                    )}
                    {run.proposal_diff && run.proposal_snapshot_digest && run.proposal_hash && (
                      <CodePatchEditor
                        key={`${run.id}:${run.proposal_hash}:${editorRevision}`}
                        project={project}
                        id={run.id}
                        baseSha={run.base_sha}
                        snapshotDigest={run.proposal_snapshot_digest}
                        proposalHash={run.proposal_hash}
                        initialDiff={run.proposal_diff}
                        draftDiff={restoredDiff}
                        readOnly={editorConflict || baseChanged}
                        disabled={!editable}
                        isCurrent={() =>
                          activeRun.current === run.id &&
                          proposalIdentity.current === editorIdentity(run) &&
                          !observedEditorConflict.current
                        }
                        onDraftChange={setPatchDraft}
                        onDirty={invalidateProof}
                        onApply={applyPreview}
                      />
                    )}
                    {edits.map((file, index) => (
                      <article className={styles.file} key={file.path}>
                        <label className={styles.checkbox}>
                          <input
                            type="checkbox"
                            checked={file.selected}
                            disabled={!editable}
                            onChange={(event) => edit(index, { selected: event.target.checked })}
                          />
                          {file.path}
                        </label>
                        <div className={styles.diff}>
                          <div>
                            <h3>− До изменения{file.before === null ? " (новый файл)" : ""}</h3>
                            <pre>{file.before ?? "Файл отсутствует"}</pre>
                          </div>
                          <label>
                            + Итоговое содержимое: {file.path}
                            <textarea
                              rows={Math.min(18, Math.max(4, file.content.split("\n").length))}
                              spellCheck={false}
                              value={file.content}
                              readOnly={editorConflict || baseChanged}
                              disabled={
                                !editorConflict && !baseChanged && (!editable || !file.selected)
                              }
                              onChange={(event) => edit(index, { content: event.target.value })}
                            />
                          </label>
                        </div>
                        {/\.forma$/i.test(file.path) && (
                          <FormaWorkbench
                            initialSource={file.content}
                            scope={"koscode:" + run.id + ":" + file.path}
                            readOnly={!editable || !file.selected}
                            onSourceChange={(content) => {
                              if (editable && file.selected) edit(index, { content });
                            }}
                          />
                        )}
                      </article>
                    ))}
                    <details aria-label="Unified diff">
                      <summary>Unified diff</summary>
                      <p className={styles.muted}>
                        Точные изменения с ограниченным контекстом; предпросмотр учитывает текущий
                        текст редактора.
                      </p>
                      {diffPreview.limited ? (
                        <p role="status">
                          Объём изменений превышает лимит предпросмотра diff. Выберите меньше
                          файлов.
                        </p>
                      ) : (
                        <pre>{diffPreview.text || "Нет выбранных изменений."}</pre>
                      )}
                    </details>
                    <button
                      disabled={!editable || !selected.length || (matchesReview && !proofDirty)}
                      onClick={() =>
                        void action(async () => {
                          if (invalidation.current) await invalidation.current;
                          return api<Run>(`${root}/${encodeURIComponent(run.id)}/review`, {
                            proposal_hash: run.proposal_hash,
                            expected_review_hash: editorReviewHash.current,
                            files: selected.map(({ path, content }) => ({ path, content }))
                          });
                        }, "review")
                      }
                    >
                      Сохранить выбранные изменения
                    </button>
                    {review && (
                      <p className={styles.muted}>
                        {matchesReview
                          ? "Просмотр соответствует выбранным изменениям."
                          : "Правки изменены. Сохраните новый просмотр и повторите проверку."}
                      </p>
                    )}
                  </section>
                )}

                {!!run.check_attempts?.length && (
                  <section className={styles.panel} aria-label="История проверок">
                    <h2>История проверок</h2>
                    {run.check_attempts.map((attempt) => (
                      <details key={attempt.run_version}>
                        <summary>
                          Версия {attempt.run_version} · {attempt.check_type} ·{" "}
                          {attempt.exitCode === null
                            ? "код завершения не получен"
                            : `exit ${attempt.exitCode}`}
                        </summary>
                        <p>
                          Основа <code>{attempt.base_sha}</code>
                        </p>
                        <p>
                          Предложение <code>{attempt.proposal_hash}</code>
                        </p>
                        {attempt.review_hash && (
                          <p>
                            Просмотр <code>{attempt.review_hash}</code>
                          </p>
                        )}
                        <p>
                          Снимок <code>{attempt.snapshotDigest}</code>
                        </p>
                        <p>
                          SHA-256 diff <code>{attempt.diff_sha256}</code>
                        </p>
                        {attempt.journal
                          .filter(({ event }) => event === "started")
                          .map(({ detail }, index) => (
                            <p key={index}>
                              <code>{detail}</code>
                            </p>
                          ))}
                        <CodeCheckEvidence check={attempt} />
                        <TerminalOutput {...attempt} />
                        <details>
                          <summary>Проверенный diff</summary>
                          <pre>{attempt.diff}</pre>
                        </details>
                      </details>
                    ))}
                  </section>
                )}
                {run.repair_request && (
                  <section className={styles.panel} aria-label="Попытка исправления">
                    <h2>Попытка исправления использована</h2>
                    <p>
                      {run.repair_request.state === "proposed"
                        ? "Новый diff подготовлен. Просмотрите его и сохраните новый просмотр."
                        : "Автоматический повтор модели отключён. Проверьте статус задачи; сохранённые правки доступны для ручного продолжения."}
                    </p>
                    <details>
                      <summary>Исходная ошибка и версия</summary>
                      <p>
                        Просмотр: <code>{run.repair_request.review_hash}</code>
                      </p>
                      <p>
                        Снимок: <code>{run.repair_request.source_snapshot_digest}</code>
                      </p>
                      <TerminalOutput {...run.repair_request.source_check} />
                    </details>
                  </section>
                )}
                {review && (
                  <section className={styles.panel} aria-label="Проверка и публикация">
                    <h2>2. Запустите разрешённую проверку</h2>
                    <label>
                      Проверка
                      <select
                        value={checkType}
                        disabled={busy || !editable}
                        onChange={(event) => {
                          setCheckType(event.target.value);
                          setCheckApproved(false);
                          setPublishApproved(false);
                        }}
                      >
                        <option value="syntax">Синтаксис JavaScript (node --check)</option>
                        <option value="node-test">Тесты Node.js (node --test)</option>
                        <option value="forma">Геометрия Forma (локально)</option>
                      </select>
                    </label>
                    <p className={styles.muted}>
                      Исполнитель использует отдельный ограниченный workspace без сети. Лимиты
                      времени и вывода применяются сервером.
                    </p>
                    <label className={styles.checkbox}>
                      <input
                        type="checkbox"
                        checked={checkApproved}
                        disabled={!editable || !matchesReview || proofDirty || patchTextDirty}
                        onChange={(event) => setCheckApproved(event.target.checked)}
                      />
                      Разрешаю запуск выбранной проверки для этих изменений
                    </label>
                    <button
                      disabled={
                        !editable ||
                        !matchesReview ||
                        !checkApproved ||
                        proofDirty ||
                        patchTextDirty
                      }
                      onClick={() =>
                        void action(() =>
                          api<Run>(`${root}/${encodeURIComponent(run.id)}/check`, {
                            review_hash: review.review_hash,
                            check: checkType,
                            approve: true
                          })
                        )
                      }
                    >
                      {run.check && run.check.status !== "passed"
                        ? "Повторить проверку"
                        : "Запустить проверку"}
                    </button>
                    {run.check && (
                      <div aria-label="Результат проверки">
                        <p>
                          Результат:{" "}
                          {hasVerifiedCodeCheck(run.check)
                            ? "Успешно"
                            : run.check.status === "passed"
                              ? "Успех не подтверждён"
                              : run.check.status === "failed"
                                ? "Ошибка"
                                : run.check.status === "unavailable"
                                  ? "Исполнитель недоступен. Проверьте подключение и повторите проверку."
                                  : run.check.status === "timed_out"
                                    ? "Превышен лимит времени. Можно повторить проверку с новым подтверждением."
                                    : run.check.status === "cancelled"
                                      ? "Проверка отменена. Можно повторить её с новым подтверждением."
                                      : run.check.status}
                        </p>
                        <p>
                          Проверенный снимок: <code>{run.check.snapshotDigest}</code>
                        </p>
                        {/NO_SUPPORTED_CHECK_FILES/u.test(
                          (run.check.stdout ?? "") + (run.check.stderr ?? "")
                        ) && <p role="status">В выбранных файлах нет тестов для этой команды.</p>}
                        <CodeCheckEvidence check={run.check} />
                        <TerminalOutput
                          stdout={run.check.stdout}
                          stderr={run.check.stderr}
                          status={
                            run.check.status === "passed" && !hasVerifiedCodeCheck(run.check)
                              ? "unverified"
                              : run.check.status
                          }
                          truncated={run.check.truncated}
                        />
                        {run.check.journal !== undefined && (
                          <details>
                            <summary>Журнал исполнителя</summary>
                            <pre>{JSON.stringify(run.check.journal, null, 2)}</pre>
                          </details>
                        )}
                      </div>
                    )}
                    {run.capabilities?.repair_once === 2 &&
                      typeof run.version === "number" &&
                      Number.isSafeInteger(run.version) &&
                      run.version > 0 &&
                      !run.repair_request &&
                      run.status === "checked" &&
                      run.check?.status === "failed" &&
                      run.check.cleanupVerified === true &&
                      (run.check.exitCode ?? 0) > 0 &&
                      !/NO_SUPPORTED_CHECK_FILES/u.test(
                        (run.check.stdout ?? "") + (run.check.stderr ?? "")
                      ) &&
                      run.check.check_type &&
                      run.check.review_hash === review.review_hash && (
                        <CodeRepairControl
                          key={`${run.id}:${review.review_hash}:${run.version}`}
                          expectedVersion={run.version}
                          checkType={run.check.check_type}
                          disabled={!editable || !matchesReview || proofDirty || patchTextDirty}
                          reviewHash={review.review_hash}
                          repair={(request) =>
                            void action(() =>
                              api<Run>(`${root}/${encodeURIComponent(run.id)}/repair-v2`, request)
                            )
                          }
                        />
                      )}
                    <hr />
                    <h2>3. Создайте черновик PR</h2>
                    {run.check?.status === "passed" && run.check.check_type !== checkType && (
                      <p role="status">Выбрана другая команда. Запустите её перед публикацией.</p>
                    )}
                    <p>
                      Ветка: <code>{review.branch}</code>
                    </p>
                    <p>Заголовок: {review.title}</p>
                    <ul>
                      {review.files.map((file) => (
                        <li key={file.path}>
                          <code>{file.path}</code>
                        </li>
                      ))}
                    </ul>
                    <label className={styles.checkbox}>
                      <input
                        type="checkbox"
                        checked={publishApproved}
                        disabled={busy || !checkingPassed || needsReconciliation}
                        onChange={(event) => setPublishApproved(event.target.checked)}
                      />
                      Подтверждаю создание этой ветки и черновика PR с перечисленными проверенными
                      файлами
                    </label>
                    <button
                      className={styles.primary}
                      disabled={busy || !checkingPassed || !publishApproved || needsReconciliation}
                      onClick={() => {
                        markPublication(project, run.id, true);
                        setUnknownPublish(true);
                        void action(() =>
                          api<Run>(`${root}/${encodeURIComponent(run.id)}/publish`, {
                            review_hash: review.review_hash,
                            publication_token: run.publication_token,
                            check: checkType,
                            approve: true
                          }).catch(async (reason: unknown) => {
                            if (reason instanceof ApiFailure && reason.code === "UNAUTHORIZED") {
                              markPublication(project, run.id, false);
                              setUnknownPublish(false);
                            } else {
                              if (
                                reason instanceof ApiFailure &&
                                [
                                  "GITHUB_BASE_CHANGED",
                                  "CHECK_COMMAND_CHANGED",
                                  "CHECK_PROPOSAL_CHANGED",
                                  "CHECK_REQUIRED",
                                  "CHECK_SNAPSHOT_MISMATCH",
                                  "STALE_REVIEW"
                                ].includes(reason.code)
                              ) {
                                markPublication(project, run.id, false);
                                setUnknownPublish(false);
                                setPublishApproved(false);
                                // The refresh below may fail too. Never retain a rejected approval.
                                setRun((current) =>
                                  current?.id === run.id
                                    ? rejectedApproval(current, reason.code)
                                    : current
                                );
                              }
                              const saved = await api<Run>(
                                `${root}/${encodeURIComponent(run.id)}`
                              ).catch(() => null);
                              if (
                                saved?.id === run.id &&
                                (["published", "uncertain", "publishing"].includes(saved.status) ||
                                  saved.error === "GITHUB_BASE_CHANGED")
                              )
                                return saved;
                            }
                            if (
                              reason instanceof ApiFailure &&
                              reason.code === "GITHUB_BASE_CHANGED"
                            )
                              return rejectedApproval(run, reason.code);
                            throw reason;
                          })
                        );
                      }}
                    >
                      Создать черновик PR в GitHub
                    </button>
                    {needsReconciliation && (
                      <div className={styles.notice}>
                        <p>
                          Исход отправки неизвестен. Сверьте состояние с GitHub перед дальнейшими
                          действиями.
                        </p>
                        {run.status === "uncertain" &&
                          run.publication &&
                          ["commit-ready", "ref-ready", "pr-ready"].includes(
                            run.publication.stage
                          ) &&
                          run.publication_token &&
                          !editorConflict &&
                          !baseChanged &&
                          !proofDirty &&
                          !patchTextDirty &&
                          run.check?.check_type === checkType && (
                            <button
                              disabled={busy}
                              onClick={() =>
                                void action(
                                  () =>
                                    api<Run>(`${root}/${encodeURIComponent(run.id)}/publish`, {
                                      review_hash: review.review_hash,
                                      publication_token: run.publication_token,
                                      check: checkType,
                                      approve: true
                                    }),
                                  "reconcile"
                                )
                              }
                            >
                              Продолжить подтверждённую публикацию
                            </button>
                          )}
                        <button
                          disabled={busy}
                          onClick={() =>
                            void action(
                              () => api<Run>(`${root}/${encodeURIComponent(run.id)}/reconcile`, {}),
                              "reconcile"
                            )
                          }
                        >
                          Сверить результат с GitHub
                        </button>
                      </div>
                    )}
                    {run.draft?.published_sha && (
                      <p>
                        Проверенный Git commit <code>{run.draft.published_sha}</code>
                      </p>
                    )}
                    {run.status === "published" &&
                      run.draft?.pr_url &&
                      /^https:\/\/github\.com\//.test(run.draft.pr_url) && (
                        <p>
                          <a href={run.draft.pr_url} target="_blank" rel="noopener noreferrer">
                            Открыть созданный PR
                          </a>
                        </p>
                      )}
                  </section>
                )}
                <section className={styles.panel}>
                  <details>
                    <summary>Журнал задачи</summary>
                    <ol>
                      {(run.log ?? []).map((item, index) => (
                        <li key={`${item.at}:${index}`}>
                          <time>{item.at}</time> · {item.event}
                        </li>
                      ))}
                    </ol>
                  </details>
                </section>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
