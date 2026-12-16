"use client";
import { useEffect, useRef, useState } from "react";
import type { CreateManagerWork, ManagerWork } from "@cosmora/contracts";
import { validateWebsiteDocument } from "@cosmora/contracts/website-document";
import { replaceSiteSourceFile, siteProjectFiles, parseSiteProject } from "./site-project";
import { CanvasComparison } from "../canvas-editor/canvas-comparison";
import { readGameSources } from "../games/game-project-sources";
import { applyV2FieldEdit } from "../games/game-project-v2-edits";
import { validateGameProjectFiles, type GameProjectFile } from "@cosmora/contracts/game-project";
import { useExecutionGate } from "../use-execution-gate";
import styles from "./sites.module.css";

export function SiteEditAgent({
  projectId,
  gameFile,
  content,
  format,
  path,
  disabled,
  onChange
}: {
  projectId: string;
  gameFile?: GameProjectFile;
  content: string;
  format: string;
  path: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const gate = useExecutionGate(projectId);
  const [goal, setGoal] = useState("");
  const [work, setWork] = useState<ManagerWork | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(false);
  const pending = useRef<CreateManagerWork | null>(null);
  const life = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const base = "/api/v1/projects/" + encodeURIComponent(projectId) + "/work";
  const file = (() => {
    try {
      if (gameFile)
        return readGameSources(content).files.find((item) => item.name === gameFile)?.content;
      return format === "html" && path === "index.html"
        ? content
        : format === "code"
          ? siteProjectFiles(parseSiteProject(content)).find(
              (item) => item.path === path && item.encoding === "utf8"
            )?.content
          : undefined;
    } catch {
      return undefined;
    }
  })();
  const pin =
    work?.request.output_contract &&
    (work.request.output_contract.kind === "website" ||
      work.request.output_contract.kind === "game_project")
      ? work.request.output_contract.edit_file
      : undefined;
  const proposal =
    work?.status === "completed" && pin
      ? work.draft?.files.find((item) => item.name === pin.path)?.content
      : undefined;
  const stale = Boolean(pin && (pin.path !== path || pin.input !== file));
  const active =
    work && ["queued", "running", "paused", "awaiting_approval", "blocked"].includes(work.status);
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, []);
  const request = async (url: string, body?: unknown) => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted) throw Error("Сеанс закрыт");
    const result = await fetch(url, {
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
    if (!result.ok) {
      if ([400, 401, 403, 404, 413, 422, 423].includes(result.status)) pending.current = null;
      throw Error("Work: HTTP " + result.status);
    }
    return (await result.json()) as ManagerWork;
  };
  const id = active ? (work?.id ?? null) : null;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      if (lock.current) return;
      void fetch(base + "/" + encodeURIComponent(id), {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      })
        .then(async (response) => {
          if (!response.ok) throw Error("Work недоступен");
          const result = (await response.json()) as ManagerWork;
          if (!controller.signal.aborted && !lock.current)
            setWork((old) =>
              old?.id === result.id && old.version <= result.version ? result : old
            );
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Не удалось обновить статус Work.");
        });
    }, 1800);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [base, id]);
  const action = async (fn: () => Promise<ManagerWork>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      if (!life.current?.signal.aborted) setWork(result);
    } catch (cause) {
      if (!life.current?.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Ошибка Work");
    } finally {
      lock.current = false;
      if (!life.current?.signal.aborted) setBusy(false);
    }
  };
  const start = () => {
    if (disabled || gate !== "clear" || active || !file || file.length > 24000 || !goal.trim())
      return;
    if (!pending.current) {
      if (
        !window.confirm(
          "Передать выбранный исходник модели через Work? Запрос учитывается в лимитах проекта."
        )
      )
        return;
      pending.current = {
        client_request_id: crypto.randomUUID(),
        worker_role: "architect",
        goal: goal.trim(),
        require_critic: true,
        output_contract: gameFile
          ? { kind: "game_project", edit_file: { path: gameFile, input: file } }
          : { kind: "website", edit_file: { path, input: file } }
      };
    }
    setApplied(false);
    void action(async () => {
      const result = await request(base, pending.current);
      pending.current = null;
      return result;
    });
  };
  const apply = () => {
    if (!pin || proposal === undefined || stale || disabled || applied) return;
    try {
      if (gameFile) {
        const project = readGameSources(content);
        if (project.v2) {
          const result = applyV2FieldEdit(content, {
            field:
              gameFile === "scene.html"
                ? "scene_html"
                : gameFile === "styles.css"
                  ? "styles_css"
                  : "game_js",
            value: proposal
          });
          if (!result.ok) throw Error(result.error);
          onChange(result.json);
        } else
          onChange(
            JSON.stringify(
              {
                format: "kosmora.game-project.v1",
                files: validateGameProjectFiles(
                  project.files.map((item) =>
                    item.name === gameFile ? { ...item, content: proposal } : item
                  )
                )
              },
              null,
              2
            )
          );
      } else if (format === "html") onChange(validateWebsiteDocument(proposal));
      else {
        let result = replaceSiteSourceFile(content, pin.path, pin.input, proposal);
        if (
          !result.ok &&
          result.error === "REINDEX_REQUIRED" &&
          window.confirm("Пересоздать адресные блоки главной страницы?")
        )
          result = replaceSiteSourceFile(content, pin.path, pin.input, proposal, true);
        if (!result.ok) throw Error(result.error);
        onChange(result.json);
      }
      setApplied(true);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Правка отклонена");
    }
  };
  return (
    <details className={styles.task}>
      <summary>ИИ-агент: правка выбранного файла</summary>
      <p>
        Файл: {path}. Один исходник до 24 000 символов, план и независимая проверка Work. Не
        отправляйте ключи и секреты.
      </p>
      <label>
        Задача агенту
        <textarea
          value={goal}
          maxLength={2000}
          disabled={disabled || busy || Boolean(active) || Boolean(pending.current)}
          onChange={(event) => setGoal(event.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={
          disabled ||
          busy ||
          Boolean(active) ||
          gate !== "clear" ||
          !file ||
          file.length > 24000 ||
          !goal.trim()
        }
        onClick={start}
      >
        {pending.current ? "Повторить отправку с тем же ключом" : "Предложить правку ИИ"}
      </button>
      <button
        type="button"
        disabled={disabled || busy || Boolean(active) || Boolean(pending.current)}
        onClick={() =>
          void action(async () => {
            const signal = life.current?.signal;
            if (!signal || signal.aborted) throw Error("Сеанс закрыт");
            const response = await fetch(base, {
              cache: "no-store",
              signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
            });
            if (!response.ok) throw Error("Не удалось восстановить историю Work");
            const result = (await response.json()) as { items: ManagerWork[] };
            const previous = result.items.find(
              (item) =>
                (item.request.output_contract?.kind === "website" ||
                  item.request.output_contract?.kind === "game_project") &&
                item.request.output_contract.kind === (gameFile ? "game_project" : "website") &&
                item.request.output_contract.edit_file?.path === path &&
                item.request.output_contract.edit_file.input === file
            );
            if (!previous) throw Error("Для текущего исходника сохранённых предложений нет");
            setApplied(false);
            return previous;
          })
        }
      >
        Восстановить последнюю задачу файла
      </button>
      {work && (
        <>
          <p role="status">Work: {work.status}</p>
          {work.plan && <p>{work.plan.summary}</p>}
          {(["approve", "resume", "cancel"] as const)
            .filter((command) =>
              command === "approve"
                ? work.status === "awaiting_approval"
                : command === "resume"
                  ? work.status === "paused"
                  : Boolean(active)
            )
            .map((command) => (
              <button
                key={command}
                type="button"
                disabled={busy || (command !== "cancel" && gate !== "clear")}
                onClick={() =>
                  void action(() =>
                    request(base + "/" + encodeURIComponent(work.id) + "/control", {
                      version: work.version,
                      action: command
                    })
                  )
                }
              >
                {command === "approve"
                  ? "Подтвердить план"
                  : command === "resume"
                    ? "Продолжить"
                    : "Отменить задачу"}
              </button>
            ))}
        </>
      )}
      {proposal !== undefined && pin && (
        <>
          <CanvasComparison
            before={{ label: "Исходник", title: pin.path, format: "code", content: pin.input }}
            after={{ label: "Предложение ИИ", title: pin.path, format: "code", content: proposal }}
          />
          <button type="button" disabled={disabled || stale || applied} onClick={apply}>
            {applied ? "Применено к черновику" : "Применить предложение ИИ"}
          </button>
          {stale && !applied && (
            <p>Исходник изменился или выбран другой файл. Создайте новое предложение.</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
