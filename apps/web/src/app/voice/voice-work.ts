import { useEffect, useRef, useState } from "react";
import type { ManagerWork } from "@cosmora/contracts";
import { startVisibleReadPolling } from "../visible-read-poller";

type Receipt = { requestId: string; workId?: string; goalHash?: string };
type Action = "cancel" | "pause" | "resume";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

function readReceipt(key: string): Receipt | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Receipt> | null;
    if (typeof value?.requestId !== "string" || !uuid.test(value.requestId)) return null;
    if (
      value.workId !== undefined &&
      (typeof value.workId !== "string" || !uuid.test(value.workId))
    )
      return null;
    if (
      value.goalHash !== undefined &&
      (typeof value.goalHash !== "string" || !/^[a-f0-9]{64}$/u.test(value.goalHash))
    )
      return null;
    return {
      requestId: value.requestId,
      ...(value.workId === undefined ? {} : { workId: value.workId }),
      ...(value.goalHash === undefined ? {} : { goalHash: value.goalHash })
    };
  } catch {
    return null;
  }
}

function persistReceipt(key: string, value: Receipt | null) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // The current dialog can still follow the accepted request.
  }
}

class WorkResponseError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string
  ) {
    super(`Koswork: HTTP ${status}`);
  }
}

async function request<T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch(path, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        })
  });
  if (!response.ok) {
    const detail: unknown =
      response.status === 409 ? await response.json().catch(() => null) : null;
    const code =
      detail && typeof detail === "object" && "error" in detail && typeof detail.error === "string"
        ? detail.error
        : undefined;
    throw new WorkResponseError(response.status, code);
  }
  return response.json() as Promise<T>;
}

export function terminalVoiceWork(status: ManagerWork["status"]) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function useVoiceWork(projectId?: string) {
  const path = projectId ? `/api/v1/projects/${encodeURIComponent(projectId)}/work` : "";
  const storageKey = "kosmora:voice-work:v1:" + projectId;
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [work, setWork] = useState<ManagerWork | null>(null);
  const [unverified, setUnverified] = useState(false);
  const pointer = useRef<Receipt | null>(null);
  useEffect(() => {
    if (!path) return;
    pointer.current = readReceipt(storageKey);
    setReceipt(pointer.current);
  }, [path, storageKey]);

  function remember(value: Receipt | null) {
    pointer.current = value;
    persistReceipt(storageKey, value);
    setReceipt(value);
  }

  function observe(current: ManagerWork, expected: Receipt) {
    if (
      current.project_id !== projectId ||
      current.request.client_request_id !== expected.requestId ||
      (expected.workId !== undefined && current.id !== expected.workId)
    )
      throw Error("Квитанция относится к другому запуску.");
    if (pointer.current?.requestId !== expected.requestId) return;
    if (pointer.current.workId !== current.id) remember({ ...expected, workId: current.id });
    setWork((previous) =>
      previous?.id === current.id && previous.version > current.version ? previous : current
    );
    setUnverified(false);
  }

  const terminal = work && terminalVoiceWork(work.status);
  useEffect(() => {
    if (!path || !receipt || terminal) return;
    return startVisibleReadPolling(
      async (signal) => {
        const current = receipt.workId
          ? await request<ManagerWork>(path + "/" + encodeURIComponent(receipt.workId), signal)
          : (await request<{ items: ManagerWork[] }>(path, signal)).items.find(
              (item) => item.request.client_request_id === receipt.requestId
            );
        if (!signal.aborted && current) observe(current, receipt);
      },
      {
        intervalMs: 2000,
        onError: (error) => {
          if (error instanceof WorkResponseError && [401, 403, 404].includes(error.status))
            setWork(null);
          setUnverified(true);
        }
      }
    );
  }, [path, receipt, terminal]);

  async function create(task: string, requestId: string) {
    if (!path) throw Error("Проект недоступен.");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(task));
    const goalHash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    const previous = terminal ? null : pointer.current;
    if (previous && previous.requestId !== requestId && previous.goalHash !== goalHash)
      throw Error("Исход запуска неизвестен. Для повтора подтвердите прежний текст поручения.");
    const expected = previous ?? { requestId, goalHash };
    remember(expected);
    setWork(null);
    try {
      const current = await request<ManagerWork>(path, undefined, {
        client_request_id: expected.requestId,
        goal: task,
        worker_role: "analyst"
      });
      observe(current, expected);
      return current.id;
    } catch (error) {
      if (
        error instanceof WorkResponseError &&
        [400, 401, 403, 404, 422].includes(error.status) &&
        !pointer.current?.workId
      )
        remember(null);
      throw error;
    }
  }

  async function control(action: Action) {
    if (!receipt?.workId) throw Error("Квитанция запуска недоступна.");
    const item = path + "/" + encodeURIComponent(receipt.workId);
    for (let attempt = 1; ; attempt++) {
      const current = await request<ManagerWork>(item);
      observe(current, receipt);
      if (terminalVoiceWork(current.status)) return current.status;
      try {
        const updated = await request<ManagerWork>(item + "/control", undefined, {
          version: current.version,
          action
        });
        observe(updated, receipt);
        return updated.status;
      } catch (error) {
        if (
          action !== "cancel" ||
          attempt === 3 ||
          !(error instanceof WorkResponseError && error.code === "STALE_EXECUTION")
        )
          throw error;
      }
    }
  }

  return { path, receipt, work, unverified, create, control };
}
