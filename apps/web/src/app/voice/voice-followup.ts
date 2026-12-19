import type { ManagerWork } from "@cosmora/contracts";
import {
  readReceipt,
  forgetWatch,
  followupKey,
  readVoiceWork,
  terminalVoiceWork,
  voiceReceiptPrefix,
  WorkResponseError,
  type Receipt
} from "./voice-work";

const messages = {
  completed: "Koswork завершил задачу. Проверьте результат.",
  failed: "Задача завершилась с ошибкой.",
  cancelled: "Koswork остановил задачу.",
  paused: "Задача приостановлена.",
  blocked: "Для продолжения нужно ваше решение.",
  awaiting_approval: "Koswork ждёт подтверждения."
} as const;

export type Watch = { project: string; receipt: Receipt; durable?: boolean; key: string };
export type Notice = { key: string; marker: string; href: string; text: string };

function previous(key: string) {
  try {
    return sessionStorage.getItem("kosmora:seen:" + key);
  } catch {
    return null;
  }
}
export function dismissNotice(notice: Notice) {
  if (notice.marker.endsWith(":done")) forgetWatch(notice.key, notice.marker.split(":")[0]!);
  try {
    sessionStorage.setItem("kosmora:seen:" + notice.key, notice.marker);
  } catch {
    /* current view only */
  }
}
export function collectWatches(owner: string) {
  const list: Watch[] = [];
  const prefix = voiceReceiptPrefix(owner);
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const project = key.slice(prefix.length);
      if (!/^[a-zA-Z0-9_-]{1,160}$/.test(project)) continue;
      const receipt = readReceipt(key);
      if (!receipt || previous(key) === receipt.requestId + ":done") continue;
      list.push({ project, receipt, key });
    }
  } catch {
    return [];
  }
  try {
    if (localStorage.getItem(followupKey(owner)) === "1") {
      for (let n = 0; n < localStorage.length; n++) {
        const key = localStorage.key(n);
        if (!key?.startsWith(prefix)) continue;
        const [project, requestId] = key.slice(prefix.length).split(":");
        if (!project || !/^[a-zA-Z0-9_-]{1,160}$/.test(project)) continue;
        const receipt = readReceipt(key, true);
        if (
          receipt?.workId &&
          receipt.requestId === requestId &&
          previous(key) !== receipt.requestId + ":done" &&
          !list.some((item) => item.receipt.requestId === receipt.requestId)
        )
          list.push({ project, receipt, key, durable: true });
      }
    }
  } catch {
    /* use tab only */
  }
  return list;
}
export function noticeFor(item: Watch, work: ManagerWork): Notice | null {
  const { receipt, project, key } = item;
  if (
    work.project_id !== project ||
    work.request?.client_request_id !== receipt.requestId ||
    (receipt.workId && work.id !== receipt.workId) ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(work.id) ||
    !Object.hasOwn(messages, work.status) ||
    !Number.isSafeInteger(work.version)
  )
    return null;
  const marker =
    receipt.requestId +
    ":" +
    (terminalVoiceWork(work.status) ? "done" : work.status + ":" + work.version);
  if (previous(key) === marker) return null;
  return {
    key,
    marker,
    href: "/?" + new URLSearchParams({ project, view: "plan", work: work.id }).toString(),
    text: messages[work.status as keyof typeof messages]
  };
}

// One read per tick, even when multiple projects are open. No execution or control requests.
export function monitorQueue(
  items: Watch[],
  emit: (notice: Notice) => void,
  clear: (key: string) => void = () => {}
) {
  const queue = [...items];
  let failures = 0;
  return {
    pending: () => queue.length,
    delay: () => Math.min(60000, 5000 * 2 ** failures),
    async read(signal: AbortSignal) {
      const item = queue.shift();
      if (!item) return;
      try {
        const work = await readVoiceWork(item.project, item.receipt, signal);
        if (signal.aborted) return;
        if (readReceipt(item.key, item.durable)?.requestId !== item.receipt.requestId)
          return clear(item.key);
        failures = 0;
        if (work) {
          const notice = noticeFor(item, work);
          if (notice) emit(notice);
          else clear(item.key);
          if (terminalVoiceWork(work.status)) return;
        } else clear(item.key);
      } catch (error) {
        if (signal.aborted) return;
        clear(item.key);
        if (error instanceof WorkResponseError && [403, 404].includes(error.status))
          forgetWatch(item.key, item.receipt.requestId);
        if (error instanceof WorkResponseError && [401, 403, 404].includes(error.status)) return;
        failures = Math.min(4, failures + 1);
      }
      queue.push(item);
    }
  };
}

export function workQuestion(phrase: string) {
  const t = phrase
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/u, "");
  if (
    /^(?:какой статус|статус|проверь статус|скажи статус|как продвигается) (?:моей |моя )?(?:задачи|задача|поручения|поручение)(?: в koswork)?$/u.test(
      t
    )
  )
    return "status";
  if (/^(?:какой |покажи |прочитай |озвучь )?план (?:задачи|поручения)(?: в koswork)?$/u.test(t))
    return "plan";
  return null;
}

export async function workAnswer(
  kind: "plan" | "status",
  project: string,
  receipt: Receipt,
  signal: AbortSignal
) {
  const current = await readVoiceWork(project, receipt, signal);
  signal.throwIfAborted();
  if (
    !current ||
    current.project_id !== project ||
    current.request.client_request_id !== receipt.requestId ||
    (receipt.workId && current.id !== receipt.workId)
  )
    throw Error("NO_MATCH");
  if (kind === "plan") {
    if (!current.plan?.summary) return "Плана пока нет.";
    return (
      "План Koswork. " +
      current.plan.summary.slice(0, 1000) +
      (current.plan.requires_external_actions ? " План включает внешние действия." : "")
    );
  }
  if (current.status === "queued") return "Поручение в очереди Koswork.";
  if (current.status === "running") {
    if (current.pause_requested) return "Пауза запрошена. Жду остановки задачи.";
    const stages = {
      plan: "Составляю план.",
      draft: "Готовлю результат.",
      review: "Проверяю результат.",
      publish: "Сохраняю результат.",
      done: "Завершаю работу."
    };
    return stages[current.stage] ?? "Задача выполняется.";
  }
  return messages[current.status] ?? "Статус не подтверждён.";
}
