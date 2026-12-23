import { createHash } from "node:crypto";
import type {
  CompanionPreferences,
  StarsOrganization,
  StarsWatchCadence,
  StarsWatchItem,
  StarsWatchState
} from "@cosmora/contracts";
import { canProposeOrganizationInitiative } from "@cosmora/core";
import {
  StarsOrganizationStoreError,
  type StarsOrgStore,
  type StarsWatchContext as Snapshot
} from "@cosmora/db";
import {
  decideInitiativeProposal,
  initiativeProposalId,
  type InitiativeProposalKind
} from "./stars-initiative.js";

type Candidate = Omit<StarsWatchItem, "emitted_at">;
type Command = { expected_version: number; expected_organization_version: number } & (
  { cadence: StarsWatchCadence } | { id: string; action: "dismiss" | "snooze" }
);
const after = (now: string, minutes: number) =>
  new Date(Date.parse(now) + minutes * 60000).toISOString();
const eventKind = (kind: Candidate["kind"]): InitiativeProposalKind =>
  kind === "reminder" ? "reminder" : "suggestion";
const key = (team: StarsOrganization, kind: Candidate["kind"], source: string, at = "") =>
  createHash("sha256")
    .update(
      JSON.stringify([
        team.team_scope,
        team.version,
        kind,
        initiativeProposalId(eventKind(kind), source, at)
      ])
    )
    .digest("hex");

function candidates(org: StarsOrganization, data: Snapshot): Candidate[] {
  // Evaluate the initiative policy once per relevant position, including denials.
  const available = new Map<string, string | undefined>();
  const agentFor = (id: string) => {
    if (!available.has(id)) {
      available.set(
        id,
        canProposeOrganizationInitiative(org, id)
          ? org.configuration.assignments.find((a) => a.id === id)?.participant_id
          : undefined
      );
    }
    return available.get(id);
  };
  const items: Candidate[] = [];
  const queues = new Map<
    string,
    { agent: string; position: string; project: string; oldest: string; count: number }
  >();
  for (const job of data.jobs()) {
    const agent = agentFor(job.assignment_id);
    if (!agent || agent !== job.participant_id) continue;
    if (job.status === "queued" || job.status === "running") {
      const group = JSON.stringify([job.project_id, job.assignment_id]);
      const queue = queues.get(group) ?? {
        agent,
        position: job.assignment_id,
        project: job.project_id,
        oldest: job.id,
        count: 0
      };
      queue.count++;
      queues.set(group, queue);
      continue;
    }
    const [title, suggestion] = {
      failed: [
        "Задача завершилась ошибкой",
        "Предлагаю проверить последний шаг и сохранённые результаты перед повтором."
      ],
      blocked: [
        "Задача заблокирована",
        "Давайте выясним, какой доступ или материал нужен для продолжения."
      ],
      awaiting_approval: [
        "Нужно ваше решение",
        "Предлагаю проверить план и разрешения перед продолжением."
      ]
    }[job.status] as [string, string];
    items.push({
      id: key(org, job.status, job.id),
      kind: job.status,
      participant_id: agent,
      assignment_id: job.assignment_id,
      title,
      suggestion,
      project_id: job.project_id,
      work_id: job.id
    });
  }
  for (const rule of data.reminders()) {
    const agent = agentFor(rule.assignment_id);
    if (!agent) continue;
    items.push({
      id: key(org, "reminder", rule.id, rule.due_at),
      kind: "reminder",
      participant_id: agent,
      assignment_id: rule.assignment_id,
      title: rule.title,
      suggestion: "Наступил срок напоминания. Предлагаю обсудить следующий шаг."
    });
  }
  for (const [group, q] of queues) {
    if (q.count < 3) continue;
    items.push({
      id: key(org, "queue", group, q.oldest),
      kind: "queue",
      participant_id: q.agent,
      assignment_id: q.position,
      title: "Несколько задач одновременно",
      suggestion:
        "В работе или очереди — " +
        q.count +
        ". Предлагаю выбрать приоритет и передать независимые задачи свободному коллеге.",
      project_id: q.project
    });
  }
  return items;
}

function preferences(
  cadence: StarsWatchCadence,
  { notifications: p }: Snapshot
): CompanionPreferences {
  return {
    enabled: cadence !== "off" && p.in_app_enabled,
    frequency: cadence === "quiet" ? "rare" : "balanced",
    max_proactive_per_day: cadence === "quiet" ? 1 : 3,
    min_gap_minutes: 60,
    quiet_hours: {
      start: p.quiet_from ?? "00:00",
      end: p.quiet_until ?? "00:00",
      timezone: p.time_zone
    },
    suppress_when_active: false,
    backoff_after_unanswered: 0,
    allow_push: false,
    allow_telegram: false
  };
}

const gate = (data: Snapshot, now: string) => {
  const { record } = data;
  return decideInitiativeProposal(
    preferences(record.cadence, data),
    {
      id: "watch",
      kind: "internal_dialog",
      mission_id: null,
      project_id: null,
      reason: "watch",
      text: ""
    },
    record.receipts.map((r) => ({ kind: eventKind(r.kind), emitted_at: r.emitted_at })),
    now
  );
};

function visible(org: StarsOrganization, data: Snapshot, now: string): StarsWatchState {
  const { record: r } = data;
  const state: StarsWatchState = {
    version: r.version,
    organization_version: org.version,
    cadence: r.organization_version === org.version ? r.cadence : "off",
    items: []
  };
  if (state.cadence === "off") return state;
  const verdict = gate(data, now);
  if (!verdict.allowed && verdict.reason === "initiative_disabled")
    return { ...state, paused: "notifications" };
  if (!verdict.allowed && verdict.reason === "quiet_hours")
    return { ...state, paused: "quiet_hours" };
  const live = r.receipts.filter(
    (r) => !r.dismissed && (!r.snoozed_until || r.snoozed_until <= now)
  );
  if (!live.length) return state;
  const current = new Map(candidates(org, data).map((c) => [c.id, c]));
  for (const receipt of live.reverse()) {
    const item = current.get(receipt.id);
    if (item) state.items.push({ ...item, emitted_at: receipt.emitted_at });
  }
  return state;
}

export function starsWatch(
  store: StarsOrgStore,
  owner: string,
  scope: string,
  command?: Command
): StarsWatchState {
  const now = new Date().toISOString();
  return store.withWatch(owner, scope, !!command, (org, data) => {
    const { record: r } = data;
    if (!command) return { value: visible(org, data, now) };
    if (
      r.version !== command.expected_version ||
      org.version !== command.expected_organization_version
    )
      throw new StarsOrganizationStoreError("STALE_VERSION");
    if ("cadence" in command) {
      if (r.organization_version !== org.version) r.receipts = [];
      r.organization_version = org.version;
      r.cadence = command.cadence;
      r.next_check = now;
    } else {
      const receipt = r.receipts.find((i) => i.id === command.id);
      if (!receipt || !visible(org, data, now).items.some((i) => i.id === command.id))
        throw new StarsOrganizationStoreError("NOT_FOUND");
      if (command.action === "dismiss") receipt.dismissed = true;
      else receipt.snoozed_until = after(now, 60);
    }
    r.version++;
    return { value: visible(org, data, now), save: r };
  });
}

// One emission per tick per team. In the same transaction, re-read permissions,
// the last attempt and delivery history. Neither the GET nor this tick runs an agent.
export function collectStarsWatch(
  store: StarsOrgStore,
  now: string,
  onFailure?: () => void
): number {
  let failures = 0;
  let emitted = 0;
  for (const { owner_id, team_scope } of store.dueWatches(now)) {
    try {
      emitted += store.withWatch<number>(owner_id, team_scope, true, (org, data) => {
        const { record: r } = data;
        if (r.cadence === "off" || r.next_check > now) return { value: 0 };
        r.next_check = after(now, 2);
        if (r.organization_version !== org.version) {
          r.version++;
          r.cadence = "off";
          r.receipts = [];
          return { value: 0, save: r };
        }
        if (!gate(data, now).allowed) return { value: 0, save: r };
        const options = candidates(org, data);
        const ids = new Set(options.map((o) => o.id));
        r.receipts = r.receipts.filter(
          (receipt) => ids.has(receipt.id) || receipt.emitted_at >= after(now, -2880)
        );
        const known = new Set(r.receipts.map((receipt) => receipt.id));
        // Cycle through trigger types so a steady backlog cannot starve reminders.
        const kinds: Candidate["kind"][] = [
          "reminder",
          "awaiting_approval",
          "blocked",
          "failed",
          "queue"
        ];
        const last = r.receipts.at(-1);
        const start = last ? kinds.indexOf(last.kind) + 1 : 0;
        const firstByKind = new Map<Candidate["kind"], Candidate>();
        for (const option of options) {
          if (!known.has(option.id) && !firstByKind.has(option.kind))
            firstByKind.set(option.kind, option);
        }
        const first = [...kinds.slice(start), ...kinds.slice(0, start)]
          .map((k) => firstByKind.get(k))
          .find(Boolean);
        if (!first) return { value: 0, save: r };
        r.receipts.push({ id: first.id, kind: first.kind, emitted_at: now });
        r.version++;
        return { value: 1, save: r };
      });
    } catch {
      // Keep other teams moving. Database errors may contain private data.
      failures++;
    }
  }
  if (failures) {
    if (!onFailure) throw new Error("STARS_WATCH_COLLECTION_FAILED");
    onFailure();
  }
  return emitted;
}
