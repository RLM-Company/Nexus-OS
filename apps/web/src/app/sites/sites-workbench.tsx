"use client";
import { validateGeneratedGameV2 } from "@cosmora/contracts/game-project-v2";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { SiteDesignPanel } from "./site-design-brief";
import type { CreateManagerWork, ManagerWork, SiteDesignBrief } from "@cosmora/contracts";
import { generatedSiteProject, validSitePageSlugs } from "@cosmora/contracts/site-project";
import type { GameGenre } from "@cosmora/contracts/game-package";
import { sellingSiteGoal } from "../games/game-site-link";
import { gameFixGoal, type GameDiagnosticState } from "../games/game-diagnostic-fix";
import { CanvasEditor, type CanvasSeed } from "../canvas-editor/canvas-editor";
import { SystemMessage } from "../ui/kosmora-controls";
import { executionGateLabels, useExecutionGate } from "../use-execution-gate";
import styles from "./sites.module.css";

const labels: Record<string, string> = {
  queued: "В очереди",
  running: "Создаём сайт",
  paused: "На паузе",
  awaiting_approval: "Проверьте план",
  blocked: "Нужно разрешение",
  completed: "Сайт подготовлен",
  failed: "Создание остановлено",
  cancelled: "Отменено"
};
const errors: Record<string, string> = {
  INVALID_GAME_PROJECT_RESULT:
    "Модель вернула неполный игровой проект. Проверьте задачу; автоматического платного повтора не было.",
  INVALID_GAME_RESULT:
    "Модель не вернула корректные данные выбранной игры. Платного повтора не было.",
  INVALID_WEBSITE_RESULT:
    "Модель не вернула полную HTML-страницу. Повторного платного запроса не было.",
  INVALID_MODEL_OUTPUT: "Модель вернула неподходящий формат. Автоматического повтора нет.",
  RECOVERY_REQUIRED: "Запуск был прерван. Проверьте результат перед новой генерацией.",
  EXECUTION_BUDGET_EXCEEDED: "Достигнут лимит этого запуска.",
  CRITIC_REJECTED: "Проверка результата не пройдена. Файлы не опубликованы.",
  USAGE_LIMIT_EXCEEDED: "Достигнут лимит аккаунта.",
  ROUTE_UNAVAILABLE: "Модель сейчас недоступна. Сохранённые сайты можно редактировать."
};
const active = (work: ManagerWork) => !["completed", "failed", "cancelled"].includes(work.status);
class BuildRequestProblem extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}
async function api<T>(url: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        }
      : {})
  });
  if (!response.ok)
    throw new BuildRequestProblem(
      response.status,
      response.status === 401
        ? "Сеанс завершён. Войдите снова."
        : response.status === 400
          ? "Параметры запуска не приняты сервером. Проверьте выбранный режим или обновите страницу."
          : response.status === 403
            ? "Для этого действия не хватает разрешения."
            : response.status === 409
              ? "Состояние изменилось. Обновите список задач."
              : "Не удалось выполнить запрос. Проверьте соединение."
    );
  return response.json() as Promise<T>;
}

export function SitesWorkbench({
  projects,
  initialProjectId,
  kind = "website"
}: {
  projects: { id: string; title: string; status: string }[];
  initialProjectId: string | null;
  kind?: "website" | "game" | "game_project";
}) {
  const [projectId, setProjectId] = useState(initialProjectId ?? "");
  const [editorDirty, setEditorDirty] = useState(false);
  const game = kind !== "website";
  useEffect(() => {
    if (initialProjectId) setProjectId((current) => current || initialProjectId);
  }, [initialProjectId]);
  return (
    <section className={styles.root} aria-label={game ? "Игровая студия" : "Студия сайтов"}>
      <header className={styles.header}>
        <small>Kosmora Studio</small>
        <h2>{game ? "Games" : "Сайты"}</h2>
        <p>
          {game
            ? kind === "game_project"
              ? "Разрабатывайте браузерные игры: собственная механика, исходники, запуск, консоль и версии проекта."
              : "Быстрые прототипы на готовых механиках: настройте правила и скачайте игру."
            : "Создавайте сайты с ИИ, редактируйте исходники, проверяйте результат и сохраняйте версии."}
        </p>
      </header>
      <label>
        {game ? "Проект игры" : "Проект сайта"}
        <select
          value={projectId}
          onChange={(event) => {
            const nextProjectId = event.target.value;
            if (nextProjectId === projectId) return;
            if (
              editorDirty &&
              !window.confirm(
                "Несохранённые изменения: применённые правки могут остаться в черновике браузера; неприменённые правки файла будут потеряны. Сначала примените и сохраните их. Всё равно переключить проект?"
              )
            )
              return;
            setEditorDirty(false);
            setProjectId(nextProjectId);
          }}
        >
          <option value="">Выберите проект</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>
      </label>
      {projectId ? (
        <SiteProject
          key={`${kind}:${projectId}`}
          projectId={projectId}
          kind={kind}
          editorDirty={editorDirty}
          onEditorDirtyChange={setEditorDirty}
          canGenerate={projects.some(
            (project) => project.id === projectId && project.status === "ACTIVE"
          )}
        />
      ) : (
        <p className={styles.caption}>
          Выберите проект: в нём будут храниться задачи, исходники и версии{" "}
          {game ? "игры" : "сайта"}.
        </p>
      )}
    </section>
  );
}

function SiteProject({
  projectId,
  canGenerate,
  kind,
  editorDirty,
  onEditorDirtyChange
}: {
  projectId: string;
  canGenerate: boolean;
  kind: "website" | "game" | "game_project";
  editorDirty: boolean;
  onEditorDirtyChange: (value: boolean) => void;
}) {
  const game = kind !== "website";
  const sourceProject = kind === "game_project";
  const statusLabels = game
    ? { ...labels, running: "Создаём игру", completed: "Прототип готов" }
    : labels;
  const [gameRuntime, setGameRuntime] = useState<"legacy" | "canvas2d_worker" | "web3d_sandbox">(
    "legacy"
  );
  const [gameMechanics, setGameMechanics] = useState("");
  const [gameStyle, setGameStyle] = useState("");
  const [genre, setGenre] = useState<GameGenre>("arcade");
  const [brief, setBrief] = useState("");
  const [multiPage, setMultiPage] = useState(false);
  const [pageList, setPageList] = useState("about\ncontact");
  const [siteAudience, setSiteAudience] = useState("");
  const [siteStyle, setSiteStyle] = useState("");
  const [design, setDesign] = useState<SiteDesignBrief | null>(null);
  const slugs = pageList
    .split(/[,\n]/u)
    .map((value) => value.trim())
    .filter(Boolean);
  const multiValid = !multiPage || validSitePageSlugs(slugs);
  const [works, setWorks] = useState<ManagerWork[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [seed, setSeed] = useState<CanvasSeed | undefined>();
  const life = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const mutation = useRef(0);
  const pending = useRef<CreateManagerWork | null>(null);
  const gate = useExecutionGate(projectId);
  const base = `/api/v1/projects/${encodeURIComponent(projectId)}/work`;
  const selected = works.find((work) => work.id === selectedId) ?? works[0];
  const running = works.some(active);
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const version = mutation.current;
      try {
        const result = await api<{ items: ManagerWork[] }>(base, controller.signal);
        if (!controller.signal.aborted && version === mutation.current && !lock.current) {
          setWorks(
            result.items.filter(
              (work) =>
                work.request.output_contract?.kind === kind &&
                !(
                  (work.request.output_contract.kind === "website" ||
                    work.request.output_contract.kind === "game_project") &&
                  work.request.output_contract.edit_file
                )
            )
          );
          setLoaded(true);
          setHistoryError("");
        }
      } catch {
        if (!controller.signal.aborted) {
          setLoaded(false);
          setHistoryError(
            "Не удалось обновить задачи. Новый запуск пока заблокирован; обновите страницу, чтобы проверить принятые запросы."
          );
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 1800);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, kind]);

  const action = async (callback: (signal: AbortSignal) => Promise<void>) => {
    const signal = life.current?.signal;
    if (lock.current || !signal || signal.aborted) return;
    lock.current = true;
    mutation.current++;
    setBusy(true);
    setError("");
    try {
      await callback(signal);
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : "Действие не завершено.");
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const remember = (work: ManagerWork) => {
    setWorks((items) => [work, ...items.filter((item) => item.id !== work.id)]);
    setSelectedId(work.id);
  };
  const create = () =>
    action(async (signal) => {
      if (!canGenerate || !loaded || gate !== "clear" || running || (!game && !multiValid)) return;
      if (!pending.current)
        pending.current = {
          client_request_id: crypto.randomUUID(),
          goal: sourceProject
            ? [
                brief.trim(),
                gameMechanics.trim() && "Механики: " + gameMechanics.trim(),
                gameStyle.trim() && "Стиль: " + gameStyle.trim()
              ]
                .filter(Boolean)
                .join("\n")
                .slice(0, 8000)
                .toWellFormed()
            : game || !multiPage
              ? brief.trim()
              : [
                  brief.trim(),
                  siteAudience.trim() && "Аудитория: " + siteAudience.trim(),
                  siteStyle.trim() && "Стиль: " + siteStyle.trim()
                ]
                  .filter(Boolean)
                  .join("\n")
                  .slice(0, 8000)
                  .toWellFormed(),
          worker_role: "analyst",
          output_contract: sourceProject
            ? {
                kind: "game_project",
                ...(gameRuntime === "legacy" ? {} : { runtime: gameRuntime })
              }
            : game
              ? { kind: "game", genre }
              : {
                  kind: "website",
                  ...(multiPage ? { page_slugs: slugs } : {}),
                  ...(design ? { design } : {})
                },
          require_critic: false
        };
      try {
        const work = await api<ManagerWork>(base, signal, pending.current);
        if (signal.aborted) return;
        remember(work);
        pending.current = null;
        setUncertain(false);
      } catch (cause) {
        if (!signal.aborted) {
          const rejected =
            cause instanceof BuildRequestProblem &&
            [400, 401, 403, 404, 413, 422, 423].includes(cause.status);
          if (rejected) pending.current = null;
          setUncertain(!rejected);
        }
        throw cause;
      }
    });
  const recover = () =>
    action(async (signal) => {
      const result = await api<{ items: ManagerWork[] }>(base, signal);
      if (signal.aborted) return;
      const work = result.items.find(
        (item) => item.request.client_request_id === pending.current?.client_request_id
      );
      if (work) {
        remember(work);
        pending.current = null;
        setUncertain(false);
      } else
        setError(
          "Задача пока не найдена. Можно повторить отправку с тем же ключом — второй экземпляр не создастся."
        );
    });
  const control = (command: "approve" | "resume" | "cancel") =>
    action(async (signal) => {
      if (!selected || (command !== "cancel" && gate !== "clear")) return;
      const work = await api<ManagerWork>(
        `${base}/${encodeURIComponent(selected.id)}/control`,
        signal,
        { version: selected.version, action: command }
      );
      if (!signal.aborted) remember(work);
    });
  // A completed game project task can seed a selling-site task in the same
  // project. Idempotency matches the primary create: one client_request_id is
  // retried until the server accepts it, never generating a second task.
  const sitePending = useRef<CreateManagerWork | null>(null);
  const [siteNotice, setSiteNotice] = useState("");
  const createSellingSite = () =>
    action(async (signal) => {
      if (!selected || !canGenerate || !loaded || gate !== "clear" || running) return;
      if (!sitePending.current)
        sitePending.current = {
          client_request_id: crypto.randomUUID(),
          goal: sellingSiteGoal(selected),
          worker_role: "analyst",
          output_contract: { kind: "website" },
          require_critic: false
        };
      try {
        await api<ManagerWork>(base, signal, sitePending.current);
        if (signal.aborted) return;
        sitePending.current = null;
        setSiteNotice(
          "Задача продающего сайта создана в этом проекте. Откройте раздел «Сайты», чтобы следить за созданием, отредактировать разделы и скачать результат."
        );
      } catch (cause) {
        if (!signal.aborted) {
          const rejected =
            cause instanceof BuildRequestProblem &&
            [400, 401, 403, 404, 413, 422, 423].includes(cause.status);
          if (rejected) sitePending.current = null;
          setUncertain(!rejected);
        }
        throw cause;
      }
    });
  // A runtime diagnostic can seed an agent repair task: the exact error, the
  // source version and the whole editor draft travel in the goal so the
  // model fixes the real bytes. Idempotent like every other create.
  const repairPending = useRef<CreateManagerWork | null>(null);
  const [repairNotice, setRepairNotice] = useState("");
  const createRepair = (diagnostic: GameDiagnosticState) =>
    action(async (signal) => {
      if (!canGenerate || !loaded || gate !== "clear" || running) return;
      if (!repairPending.current)
        repairPending.current = {
          client_request_id: crypto.randomUUID(),
          goal:
            gameFixGoal(diagnostic) +
            (selected
              ? ` Исходная задача игры: ${selected.request.goal.trim().slice(0, 3000)}`
              : ""),
          worker_role: "analyst",
          output_contract: { kind: "game_project" },
          require_critic: false
        };
      try {
        await api<ManagerWork>(base, signal, repairPending.current);
        if (signal.aborted) return;
        repairPending.current = null;
        setRepairNotice(
          "Задача исправления создана в этом проекте. После её завершения откройте новый результат и запустите его: ошибка должна исчезнуть, а предыдущие версии останутся в истории."
        );
      } catch (cause) {
        if (!signal.aborted) {
          const rejected =
            cause instanceof BuildRequestProblem &&
            [400, 401, 403, 404, 413, 422, 423].includes(cause.status);
          if (rejected) repairPending.current = null;
          setUncertain(!rejected);
        }
        throw cause;
      }
    });
  const [agentVisible, setAgentVisible] = useState(true);
  const agent = (
    <>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        {kind === "game" && (
          <label>
            Механика игры
            <select
              value={genre}
              disabled={busy || uncertain}
              onChange={(event) => setGenre(event.target.value as GameGenre)}
            >
              <option value="arcade">Сбор предметов и препятствия</option>
              <option value="memory">Найди пары</option>
              <option value="quiz">Викторина</option>
            </select>
          </label>
        )}
        <label>
          Что создаём?
          <textarea
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
            maxLength={7000}
            disabled={busy || uncertain}
            rows={4}
            placeholder={
              sourceProject
                ? "Опишите игру: механика, управление, уровни, условия победы и визуальный стиль. Например: платформер про лунного робота с гравитацией, прыжками, препятствиями и перезапуском…"
                : game
                  ? "Тема, названия предметов, сложность или содержание вопросов. Например: космическая аркада — собрать звёзды и избегать астероидов…"
                  : "Например, страница студии архитектуры: проекты, услуги, команда и контакты. Спокойная типографика, адаптация для телефона…"
            }
          />
        </label>
        {sourceProject && (
          <fieldset className={styles.generationSettings}>
            <legend>Игровой проект</legend>
            <label>
              Движок
              <select
                aria-label="Движок игры"
                value={gameRuntime}
                disabled={busy || uncertain}
                onChange={(e) => setGameRuntime(e.target.value as typeof gameRuntime)}
              >
                <option value="legacy">Совместимый Canvas 2D (v1)</option>
                <option value="canvas2d_worker">Canvas 2D (v2)</option>
                <option value="web3d_sandbox">3D — лабиринт и коллизии (v2)</option>
              </select>
            </label>
            <label>
              Механики и управление
              <textarea
                maxLength={400}
                value={gameMechanics}
                disabled={busy || uncertain}
                onChange={(e) => setGameMechanics(e.target.value)}
              />
            </label>
            <label>
              Стиль игры
              <input
                maxLength={400}
                value={gameStyle}
                disabled={busy || uncertain}
                onChange={(e) => setGameStyle(e.target.value)}
              />
            </label>
          </fieldset>
        )}
        {!game && (
          <fieldset className={styles.generationSettings}>
            <legend>Структура сайта</legend>
            <label>
              <select
                aria-label="Тип сайта"
                value={multiPage ? "multi" : "single"}
                disabled={busy || uncertain}
                onChange={(event) => setMultiPage(event.target.value === "multi")}
              >
                <option value="single">Одна HTML-страница</option>
                <option value="multi">Несколько страниц + общий CSS</option>
              </select>
            </label>
            {multiPage && (
              <>
                <label>
                  Дополнительные страницы (адреса)
                  <textarea
                    rows={3}
                    value={pageList}
                    maxLength={210}
                    disabled={busy || uncertain}
                    onChange={(event) => setPageList(event.target.value)}
                  />
                </label>
                <small className={styles.caption}>
                  index.html добавляется автоматически. До пяти дополнительных адресов латиницей, по
                  одному на строку.
                </small>
                {!multiValid && <p role="alert">Укажите от 1 до 5 уникальных адресов без index.</p>}
                <label>
                  Целевая аудитория
                  <input
                    value={siteAudience}
                    maxLength={400}
                    disabled={busy || uncertain}
                    onChange={(event) => setSiteAudience(event.target.value)}
                  />
                </label>
                <label>
                  Визуальный стиль
                  <input
                    value={siteStyle}
                    maxLength={400}
                    disabled={busy || uncertain}
                    onChange={(event) => setSiteStyle(event.target.value)}
                  />
                </label>
              </>
            )}
          </fieldset>
        )}
        {!game && (
          <SiteDesignPanel
            projectId={projectId}
            enabled={canGenerate && gate === "clear"}
            disabled={busy || uncertain}
            value={design}
            onChange={setDesign}
          />
        )}
        <div className={styles.row}>
          <button
            type="submit"
            className={styles.primary}
            disabled={
              !brief.trim() ||
              !loaded ||
              !canGenerate ||
              busy ||
              running ||
              gate !== "clear" ||
              (!game && !multiValid)
            }
          >
            {uncertain
              ? "Повторить отправку с тем же ключом"
              : game
                ? "Создать игру"
                : "Создать сайт"}
          </button>
          {uncertain && (
            <button type="button" disabled={busy} onClick={() => void recover()}>
              Проверить запуск
            </button>
          )}
        </div>
        <p className={styles.caption}>
          {sourceProject
            ? "ИИ создаст scene.html, styles.css и game.js. Исходники можно менять, запускать в браузере, сохранять версиями и экспортировать целым проектом. Выберите v2 для структурированного проекта или ограниченного игрового 3D-мира."
            : game
              ? "До трёх обращений к ИИ: план, данные игры и проверка по сложности. После создания можно играть без новых запросов к модели."
              : "До трёх обращений к ИИ: план, HTML/CSS и проверка по сложности. Результат сохраняется в проекте; публикация в интернете выполняется отдельно."}
        </p>
        {!canGenerate && (
          <p>Генерация доступна в активном проекте. Сохранённые файлы можно открыть в редакторе.</p>
        )}
        {gate !== "clear" && <p role="status">{executionGateLabels[gate]}</p>}
      </form>
      {error && <SystemMessage>{error}</SystemMessage>}
      {historyError && <SystemMessage>{historyError}</SystemMessage>}
      {!!works.length && (
        <section
          className={styles.task}
          aria-label={game ? "Задачи создания игр" : "Задачи создания сайтов"}
        >
          <label>
            Сохранённые задачи
            <select
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
              disabled={busy}
            >
              {works.map((work) => (
                <option key={work.id} value={work.id}>
                  {work.request.goal.slice(0, 65)} · {statusLabels[work.status]}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <>
              <strong role="status">{statusLabels[selected.status]}</strong>
              {selected.plan && <p>{selected.plan.summary}</p>}
              <ol>
                {selected.events.slice(-4).map((event) => (
                  <li key={event.sequence}>{event.message}</li>
                ))}
              </ol>
              {selected.error_code && (
                <p role="alert">
                  {errors[selected.error_code] ?? "Задача остановлена: " + selected.error_code}
                </p>
              )}
              <div className={styles.row}>
                {selected.status === "awaiting_approval" && (
                  <button
                    type="button"
                    disabled={busy || gate !== "clear"}
                    onClick={() => void control("approve")}
                  >
                    Подтвердить план
                  </button>
                )}
                {selected.status === "paused" && (
                  <button
                    type="button"
                    disabled={busy || gate !== "clear"}
                    onClick={() => void control("resume")}
                  >
                    Продолжить
                  </button>
                )}
                {selected.status === "blocked" && (
                  <Link href={`/control-center?project=${encodeURIComponent(projectId)}`}>
                    Проверить разрешение
                  </Link>
                )}
                {active(selected) && (
                  <button type="button" disabled={busy} onClick={() => void control("cancel")}>
                    Отменить создание
                  </button>
                )}
                {selected.status === "completed" &&
                  !!selected.draft &&
                  (sourceProject ||
                    selected.draft.files.some(
                      (file) => file.name === (game ? "game.json" : "index.html")
                    )) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const storageId = `${kind}:${selected.id}`;
                        // Re-seeding the same Canvas resets its initialization effect
                        // and can silently replace unsaved edits. A repeated open is a no-op.
                        if (seed?.storageId === storageId) return;
                        if (
                          editorDirty &&
                          !window.confirm(
                            "Есть несохранённые изменения. Неприменённые правки файла будут потеряны. Сначала примените их и сохраните версию. Всё равно открыть?"
                          )
                        )
                          return;
                        onEditorDirtyChange(false);
                        const bundle =
                          selected.request.output_contract?.kind === "website"
                            ? selected.request.output_contract.page_slugs
                            : undefined;
                        let projectContent: string | undefined;
                        if (bundle) {
                          try {
                            projectContent = generatedSiteProject(
                              selected.draft!.files,
                              bundle,
                              selected.plan?.summary ?? "Сайт"
                            );
                          } catch {
                            setError(
                              "Не удалось открыть многостраничный результат: набор файлов не прошёл проверку."
                            );
                            return;
                          }
                        }
                        if (
                          sourceProject &&
                          selected.request.output_contract?.kind === "game_project" &&
                          selected.request.output_contract.runtime
                        ) {
                          try {
                            projectContent = JSON.stringify(
                              validateGeneratedGameV2(
                                selected.draft!.files,
                                selected.request.output_contract.runtime
                              ),
                              null,
                              2
                            );
                          } catch {
                            setError("Пакет Games v2 не прошёл проверку.");
                            return;
                          }
                        }
                        setSeed({
                          storageId,
                          title: selected.plan?.summary.slice(0, 60) || (game ? "Игра" : "Сайт"),
                          format: game || bundle ? "code" : "html",
                          content:
                            projectContent ??
                            (sourceProject
                              ? JSON.stringify(
                                  {
                                    format: "kosmora.game-project.v1",
                                    files: selected.draft!.files
                                  },
                                  null,
                                  2
                                )
                              : selected.draft!.files.find(
                                  (file) => file.name === (game ? "game.json" : "index.html")
                                )!.content)
                        });
                      }}
                    >
                      {game ? "Открыть игру в редакторе" : "Открыть сайт в редакторе"}
                    </button>
                  )}
                {sourceProject && selected.status === "completed" && !!selected.draft && (
                  <button
                    type="button"
                    disabled={busy || !canGenerate || running || gate !== "clear"}
                    onClick={() => void createSellingSite()}
                  >
                    Продающий сайт к игре
                  </button>
                )}
              </div>
              {siteNotice && <p role="status">{siteNotice}</p>}
              {repairNotice && <p role="status">{repairNotice}</p>}
            </>
          )}
        </section>
      )}
    </>
  );
  const editor = (
    <CanvasEditor
      key={seed?.storageId ?? `${kind}-library`}
      projectId={projectId}
      onDirtyChange={onEditorDirtyChange}
      sitePreview={!game}
      gamePreview={kind === "game"}
      gameSource={sourceProject}
      {...(sourceProject ? { onGameFixRequest: (d) => void createRepair(d) } : {})}
      {...(seed ? { initialDraft: seed } : {})}
    />
  );
  if (game && !sourceProject)
    return (
      <>
        {agent}
        {editor}
      </>
    );
  return (
    <section
      className={styles.studioShell}
      aria-label={sourceProject ? "Рабочая область Games" : "Рабочая область Sites"}
    >
      <div className={styles.studioBar}>
        <strong>{sourceProject ? "Games / Студия" : "Sites / Студия"}</strong>
        <span className={styles.caption}>
          {editorDirty ? "Есть несохранённые изменения" : "Нет несохранённых изменений"}
        </span>
        <button
          type="button"
          aria-expanded={agentVisible}
          onClick={() => setAgentVisible((value) => !value)}
        >
          {agentVisible ? "Скрыть агента" : "Показать агента"}
        </button>
      </div>
      <div className={styles.studioGrid} data-agent={agentVisible ? "open" : "closed"}>
        <aside
          className={styles.agentPane}
          aria-label={sourceProject ? "Агент разработки игры" : "Агент разработки сайта"}
          hidden={!agentVisible}
        >
          <div className={styles.agentHeading}>
            <strong>Агент разработки</strong>
            <small>Work</small>
          </div>
          {agent}
        </aside>
        <div className={styles.studioEditor}>{editor}</div>
      </div>
    </section>
  );
}
