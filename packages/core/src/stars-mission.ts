/** Stars team mission state machine.
 *
 * Pure and deterministic. Reuses the existing Kosmora concepts (manager,
 * executors, Work DAG node ids, immutable artifacts and explicit acceptance)
 * without changing shared contracts. A mission always has one manager and at
 * least one executor; the senior agent verifies the combined result, while a
 * human acceptance remains a separate, explicit act.
 */
import type { SkillResultEvaluation, SkillResultReport } from "@cosmora/contracts";
import { checkStarsStyle } from "./stars-agent-skills.js";

export type AgentRole = "manager" | "executor" | "senior";

export type MissionAgent = {
  id: string;
  role: AgentRole;
  task: string;
  /** Scopes this agent may read: personal id or shared team scope. */
  context_scopes: string[];
  status: "assigned" | "working" | "completed" | "failed" | "replaced" | "cancelled";
  replaced_by: string | null;
  handoff: string | null;
};

export type MissionMessage = {
  id: string;
  from: string;
  to: string;
  text: string;
  at: number;
};

export type MissionResult = {
  agent_id: string;
  summary: string;
  artifact_ref: string | null;
  verification: "pending" | "verified" | "rejected";
  verified_by: string | null;
  /** Explicit, deterministic style/structure check. Absent means not checked. */
  style_check?: SkillResultReport;
};

export type MissionStage =
  "briefing" | "planning" | "working" | "verifying" | "completed" | "paused" | "cancelled";

export type MissionBrief = {
  author: string;
  responsible: string;
  input_versions: string[];
  criteria: string[];
  acceptance_rules: string[];
};
export type StarsMission = {
  id: string;
  team_scope: string;
  version: number;
  goal: string;
  brief: MissionBrief | null;
  stage: MissionStage;
  agents: MissionAgent[];
  dependencies: Record<string, string[]>;
  messages: MissionMessage[];
  results: MissionResult[];
  combined_result: string | null;
  accepted_by_human: string | null;
  stop_reason: string | null;
  conflicts: Array<{ from: string; text: string; at: number }>;
  /** Verdict of the responsible actor after arbitration; kept verbatim. */
  resolution: { actor: string; decision: string; chosen_from: string | null; at: number } | null;
  question: string | null;
  history: string[];
};

export type StarsMissionEvent =
  | {
      type: "brief";
      goal: string;
      author?: string;
      responsible?: string;
      input_versions?: string[];
      criteria?: string[];
      acceptance_rules?: string[];
      expected_version?: number;
    }
  | { type: "clarify"; question: string; expected_version?: number }
  | {
      type: "plan";
      agents: Array<{ id: string; role: AgentRole; task: string; context_scopes: string[] }>;
      dependencies?: Record<string, string[]>;
      expected_version?: number;
    }
  | { type: "assign"; agent_id: string; task: string; expected_version?: number }
  | { type: "message"; from: string; to: string; text: string; expected_version?: number }
  | {
      type: "result";
      agent_id: string;
      summary: string;
      artifact_ref?: string | null;
      style_evaluation?: SkillResultEvaluation;
      expected_version?: number;
    }
  | {
      type: "verify";
      agent_id: string;
      verdict: "verified" | "rejected";
      verified_by: string;
      expected_version?: number;
    }
  | { type: "fail"; agent_id: string; reason: string; expected_version?: number }
  | { type: "replace"; failed_agent_id: string; replacement_id: string; expected_version?: number }
  | { type: "handoff"; from: string; to: string; task: string; expected_version?: number }
  | { type: "combine"; summary: string; expected_version?: number }
  | { type: "conflict"; from: string; text: string; expected_version?: number }
  | {
      type: "resolve";
      actor: string;
      decision: string;
      chosen_from?: string | null;
      expected_version?: number;
    }
  | { type: "accept"; actor: string; expected_version?: number }
  | { type: "pause"; expected_version?: number }
  | { type: "resume"; expected_version?: number }
  | { type: "cancel"; expected_version?: number };

export class StarsMissionConflict extends Error {
  constructor(message = "STARS_MISSION_CONFLICT") {
    super(message);
    this.name = "StarsMissionConflict";
  }
}

export function createStarsMission(input: {
  id: string;
  team_scope: string;
  goal?: string;
}): StarsMission {
  if (!input.id || !input.team_scope) throw new Error("INVALID_STARS_MISSION");
  return {
    id: input.id,
    team_scope: input.team_scope,
    version: 1,
    goal: input.goal?.trim() ?? "",
    brief: null,
    stage: "briefing",
    agents: [],
    dependencies: {},
    messages: [],
    results: [],
    combined_result: null,
    accepted_by_human: null,
    stop_reason: null,
    conflicts: [],
    resolution: null,
    question: null,
    history: ["mission created"]
  };
}

const bump = (state: StarsMission, entry: string): StarsMission => ({
  ...state,
  version: state.version + 1,
  history: [...state.history, entry]
});

const check = (state: StarsMission, expected?: number) => {
  if (expected !== undefined && expected !== state.version)
    throw new StarsMissionConflict("STALE_MISSION_VERSION");
};

const agent = (state: StarsMission, id: string) => state.agents.find((a) => a.id === id);
const terminal = (state: StarsMission) =>
  state.stage === "completed" || state.stage === "cancelled";

/** A context scope is granted only when it is the team scope or listed on the
 * agent. Human/owner scopes are never inferred from mission membership. */
export function canReadContext(state: StarsMission, agentId: string, scope: string): boolean {
  const member = agent(state, agentId);
  if (!member || ["failed", "replaced", "cancelled"].includes(member.status)) return false;
  if (scope === state.team_scope) return true;
  // Older saved missions copied the predecessor's private grants on replacement.
  if (state.agents.some((previous) => previous.replaced_by === agentId)) return false;
  return member.context_scopes.includes(scope);
}

export function pendingWork(state: StarsMission, agentId: string): string | null {
  const member = agent(state, agentId);
  if (!member || member.status !== "assigned" || !member.handoff) return null;
  return member.handoff;
}

export function applyStarsMissionEvent(
  state: StarsMission,
  event: StarsMissionEvent,
  now = Date.now()
): StarsMission {
  check(state, event.expected_version);
  if (state.stage === "cancelled") return state;
  if (state.stage === "completed" && event.type !== "accept") return state;

  switch (event.type) {
    case "brief": {
      const goal = event.goal.trim();
      if (!goal) return state;
      const brief: MissionBrief | null =
        event.author && event.responsible
          ? {
              author: event.author,
              responsible: event.responsible,
              input_versions: [...(event.input_versions ?? [])],
              criteria: [...(event.criteria ?? [])],
              acceptance_rules: [...(event.acceptance_rules ?? [])]
            }
          : state.brief;
      return bump({ ...state, goal, brief, stage: "planning", question: null }, "goal accepted");
    }
    case "clarify": {
      const question = event.question.trim();
      if (!question) return state;
      return bump({ ...state, question }, "clarification requested");
    }
    case "plan": {
      // Replanning must not resurrect a replaced identity or reset an existing result.
      if (
        state.stage === "briefing" ||
        state.results.length ||
        state.agents.some((member) => member.status === "replaced")
      )
        return state;
      if (event.agents.some((a) => !a.id || !a.task.trim())) return state;
      const roles = event.agents.filter((a) => a.role === "manager");
      const executors = event.agents.filter((a) => a.role === "executor");
      if (roles.length !== 1 || executors.length < 1) return state;
      const ids = new Set(event.agents.map((a) => a.id));
      if (ids.size !== event.agents.length) return state;
      const dependencies = event.dependencies ?? {};
      if (
        Object.entries(dependencies).some(
          ([id, deps]) =>
            !ids.has(id) ||
            new Set(deps).size !== deps.length ||
            deps.some((dep) => !ids.has(dep) || dep === id)
        )
      )
        return state;
      const resolved = new Set<string>();
      let changed = true;
      while (changed) {
        changed = false;
        for (const id of ids) {
          if (!resolved.has(id) && (dependencies[id] ?? []).every((dep) => resolved.has(dep))) {
            resolved.add(id);
            changed = true;
          }
        }
      }
      if (resolved.size !== ids.size) return state;
      const agents: MissionAgent[] = event.agents.map((a) => ({
        id: a.id,
        role: a.role,
        task: a.task.trim(),
        context_scopes: [...a.context_scopes],
        status: "assigned",
        replaced_by: null,
        handoff: null
      }));
      return bump(
        {
          ...state,
          agents,
          dependencies: { ...(event.dependencies ?? {}) },
          stage: "working",
          question: null
        },
        "plan accepted: one manager and executors assigned"
      );
    }
    case "assign": {
      const member = agent(state, event.agent_id);
      if (!member || !["assigned", "working"].includes(member.status)) return state;
      const task = event.task.trim();
      if (!task) return state;
      return bump(
        {
          ...state,
          agents: state.agents.map((a) =>
            a.id === member.id ? { ...a, task, handoff: null, status: "assigned" as const } : a
          )
        },
        `task reassigned to ${member.id}`
      );
    }
    case "message": {
      if (
        !canReadContext(state, event.from, state.team_scope) ||
        !canReadContext(state, event.to, state.team_scope)
      )
        return state;
      return bump(
        {
          ...state,
          messages: [
            ...state.messages,
            {
              id: `m-${state.version + 1}`,
              from: event.from,
              to: event.to,
              text: event.text,
              at: now
            }
          ]
        },
        `message ${event.from} -> ${event.to}`
      );
    }
    case "result": {
      if (terminal(state)) return state;
      const member = agent(state, event.agent_id);
      if (!member || !["assigned", "working"].includes(member.status)) return state;
      // A dependent executor may report only after every prerequisite has
      // actually finished. A failed/replaced prerequisite stays open via its
      // handoff, so a late result cannot bypass the dependency gate.
      const blockers = (state.dependencies[member.id] ?? []).filter((dep) => {
        const upstream = agent(state, dep);
        return !upstream || upstream.status !== "completed";
      });
      if (blockers.length) return state;
      return bump(
        {
          ...state,
          agents: state.agents.map((a) =>
            a.id === member.id ? { ...a, status: "completed" as const } : a
          ),
          results: [
            ...state.results.filter((r) => r.agent_id !== member.id),
            {
              agent_id: member.id,
              summary: event.summary,
              artifact_ref: event.artifact_ref ?? null,
              verification: "pending",
              verified_by: null,
              ...(event.style_evaluation
                ? {
                    style_check: checkStarsStyle({
                      ...event.style_evaluation,
                      answer: event.summary
                    })
                  }
                : {})
            }
          ]
        },
        `result from ${member.id}`
      );
    }
    case "verify": {
      if (terminal(state)) return state;
      const reviewer = agent(state, event.verified_by);
      if (
        (reviewer &&
          (reviewer.role === "executor" ||
            !canReadContext(state, reviewer.id, state.team_scope))) ||
        agent(state, event.agent_id)?.status !== "completed" ||
        !state.results.some((r) => r.agent_id === event.agent_id && r.verification !== "verified")
      )
        return state;
      return bump(
        {
          ...state,
          stage: "verifying",
          results: state.results.map((r) =>
            r.agent_id === event.agent_id
              ? { ...r, verification: event.verdict, verified_by: event.verified_by }
              : r
          )
        },
        `${event.agent_id} result ${event.verdict} by ${event.verified_by}`
      );
    }
    case "fail": {
      const member = agent(state, event.agent_id);
      if (!member) return state;
      // A completed executor keeps its accepted result. A manager failure
      // never re-arms work that already succeeded: only the failed role itself
      // is transferable through `replace`.
      const rejected = state.results.some(
        (result) => result.agent_id === member.id && result.verification === "rejected"
      );
      if (
        !["assigned", "working"].includes(member.status) &&
        !(member.status === "completed" && rejected)
      )
        return state;
      return bump(
        {
          ...state,
          agents: state.agents.map((a) =>
            a.id === member.id
              ? { ...a, status: "failed" as const, handoff: a.handoff ?? a.task }
              : a
          )
        },
        `${member.id} failed: ${event.reason}`
      );
    }
    case "replace": {
      const failed = agent(state, event.failed_agent_id);
      if (!failed || failed.status !== "failed") return state;
      if (!event.replacement_id.trim() || agent(state, event.replacement_id)) return state;
      return bump(
        {
          ...state,
          agents: [
            ...state.agents.map((a) =>
              a.id === failed.id
                ? { ...a, status: "replaced" as const, replaced_by: event.replacement_id }
                : a
            ),
            {
              id: event.replacement_id,
              role: failed.role,
              task: failed.handoff ?? failed.task,
              context_scopes: [state.team_scope],
              status: "assigned",
              replaced_by: null,
              handoff: failed.handoff
            }
          ],
          dependencies: Object.fromEntries(
            Object.entries(state.dependencies).map(([id, deps]) => [
              id === failed.id ? event.replacement_id : id,
              deps.map((dep) => (dep === failed.id ? event.replacement_id : dep))
            ])
          )
        },
        `replacement ${failed.id} -> ${event.replacement_id} received unfinished work`
      );
    }
    case "handoff": {
      const to = agent(state, event.to);
      if (
        !canReadContext(state, event.from, state.team_scope) ||
        !to ||
        event.from === to.id ||
        !event.task.trim() ||
        !["assigned", "working"].includes(to.status)
      )
        return state;
      return bump(
        {
          ...state,
          agents: state.agents.map((a) =>
            a.id === to.id ? { ...a, handoff: event.task, status: "assigned" as const } : a
          )
        },
        `unfinished part handed from ${event.from} to ${event.to}`
      );
    }
    case "combine": {
      if (state.stage !== "verifying") return state;
      const manager = state.agents.find(
        (a) => a.role === "manager" && !["failed", "replaced", "cancelled"].includes(a.status)
      );
      const executors = state.agents.filter(
        (a) => a.role === "executor" && a.status !== "replaced"
      );
      if (!manager || !event.summary.trim() || !executors.length) return state;
      if (
        executors.some(
          (a) =>
            a.status !== "completed" ||
            !state.results.some((r) => r.agent_id === a.id && r.verification === "verified")
        ) ||
        state.results.some((r) => r.verification === "pending")
      )
        return state;
      return bump(
        {
          ...state,
          stage: "completed",
          combined_result: event.summary,
          question: null
        },
        "senior combined the verified results"
      );
    }
    case "conflict": {
      if (terminal(state)) return state;
      return bump(
        {
          ...state,
          stage: "paused",
          stop_reason: "CONFLICTING_INSTRUCTIONS",
          conflicts: [...state.conflicts, { from: event.from, text: event.text, at: now }],
          question: `Нужно решение ответственного: конфликт указаний от ${event.from}`
        },
        `conflict recorded from ${event.from}`
      );
    }
    case "resolve": {
      // Only a paused conflict can be arbitrated, and the responsible actor
      // must pick one recorded instruction. The decision is stored verbatim;
      // the losing instruction stays in history, never silently applied.
      if (state.stop_reason !== "CONFLICTING_INSTRUCTIONS") return state;
      const decision = event.decision.trim();
      if (!decision) return state;
      if (event.chosen_from && !state.conflicts.some((c) => c.from === event.chosen_from))
        return state;
      return bump(
        {
          ...state,
          stage: "working",
          stop_reason: null,
          question: null,
          resolution: {
            actor: event.actor,
            decision,
            chosen_from: event.chosen_from ?? null,
            at: now
          },
          history: [
            ...state.history,
            `resolved by ${event.actor}: ${decision} (chosen_from: ${event.chosen_from ?? "—"})`
          ]
        },
        `conflict resolved by ${event.actor}`
      );
    }
    case "accept": {
      if (state.stage !== "completed" || !state.results.some((r) => r.verification === "verified"))
        return state;
      if (state.accepted_by_human) return state;
      return bump(
        { ...state, accepted_by_human: event.actor },
        `human acceptance by ${event.actor}`
      );
    }
    case "pause":
      if (state.stage === "completed" || state.stage === "paused") return state;
      return bump({ ...state, stage: "paused" }, "mission paused");
    case "resume":
      if (state.stage !== "paused") return state;
      return bump({ ...state, stage: "working" }, "mission resumed");
    case "cancel":
      return bump(
        {
          ...state,
          stage: "cancelled",
          question: null,
          agents: state.agents.map((a) =>
            ["assigned", "working"].includes(a.status) ? { ...a, status: "cancelled" as const } : a
          )
        },
        "mission cancelled"
      );
  }
}
