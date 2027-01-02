import {
  parseStarsCase,
  type StarsCase,
  type ManagerWork,
  type OrganizationCanvas,
  type StarsOrganizationInput
} from "@cosmora/contracts";
import { organizationAssignments } from "@cosmora/core";
import type { ManagerWorkStore } from "@cosmora/db";

export function networkDistances(
  start: string,
  input: StarsOrganizationInput,
  canvas: OrganizationCanvas,
  allowed: Set<string>
) {
  const active = new Set(
    input.participants
      .filter(
        (p) =>
          p.kind === "agent" &&
          !p.archived &&
          (p.status ?? "active") === "active" &&
          allowed.has(p.id)
      )
      .map((p) => p.id)
  );
  const links = new Map<string, Set<string>>();
  for (const id of active) links.set(id, new Set());
  const link = (a: string, b: string | null | undefined) => {
    if (!b || !active.has(a) || !active.has(b)) return;
    links.get(a)?.add(b);
    links.get(b)?.add(a);
  };
  for (const edge of canvas.edges) link(edge.from, edge.to);
  for (const n of canvas.nodes) link(n.participant_id, n.satellite_of);
  const roles = new Map(
    input.assignments.filter((a) => (a.status ?? "active") === "active").map((a) => [a.id, a])
  );
  for (const a of roles.values())
    if (a.manager_assignment_id)
      link(a.participant_id, roles.get(a.manager_assignment_id)?.participant_id);
  const distances = new Map<string, number>();
  if (!active.has(start)) return distances;
  distances.set(start, 0);
  for (const [id, distance] of distances)
    for (const peer of links.get(id) ?? [])
      if (!distances.has(peer)) distances.set(peer, distance + 1);
  return distances;
}

export type RecalledCase = { source_work: string; author: string; hops: number; record: StarsCase };
type Match = { score: number; entry: RecalledCase };
function normalized(value: string) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}
function pattern({ record }: RecalledCase) {
  return JSON.stringify([record.situation, record.action].map(normalized));
}
// Only compare records that have already passed the live audience checks.
export function learningExamples(matches: Match[]) {
  const seen = new Set<string>();
  const groups = new Map<string, Match[]>();
  for (const match of matches) {
    if (seen.has(match.entry.source_work)) continue;
    seen.add(match.entry.source_work);
    const key = pattern(match.entry);
    const group = groups.get(key) ?? [];
    group.push(match);
    groups.set(key, group);
  }
  const ranked = [...groups.values()]
    .map((group) => {
      const worked = group.filter((m) => m.entry.record.result === "worked").length;
      const failed = group.filter((m) => m.entry.record.result === "failed").length;
      const assessment =
        worked && failed ? "mixed" : failed ? "caution" : worked ? "positive" : "unconfirmed";
      const score = Math.max(...group.map((m) => m.score));
      const own = group.some((m) => m.entry.hops === 0);
      const example =
        group.find(
          (m) => m.entry.record.result === (failed ? "failed" : worked ? "worked" : "unknown")
        ) ?? group[0]!;
      return {
        ...example.entry,
        score,
        mentor_example: !own && score > 0 && worked > 0 && !failed,
        reports: { worked, failed, unknown: group.length - worked - failed, assessment }
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score || Number(b.mentor_example) - Number(a.mentor_example) || a.hops - b.hops
    );
  // Pair a relevant warning with a distinct method for the same situation.
  // Never bring a fourth record into the prompt, or infer a new audience.
  const relevant = ranked.filter((item) => item.score > 0);
  const selected = relevant.slice(0, 3);
  type Example = (typeof selected)[number];
  const pairs = (warning: Example, success: Example) =>
    warning.reports.failed > 0 &&
    success.reports.assessment === "positive" &&
    normalized(warning.record.situation) === normalized(success.record.situation);
  for (const [index, example] of selected.entries()) {
    const counterpart = relevant.find((other) => pairs(example, other) || pairs(other, example));
    if (!counterpart) continue;
    if (!selected.includes(counterpart)) {
      selected.splice(index === 2 ? 1 : 2, 1);
      selected.push(counterpart);
    }
    break;
  }
  return selected.map((item) => {
    const alternative = selected.find((other) => pairs(item, other));
    return {
      ...item,
      approach: item.reports.failed
        ? alternative
          ? "compare_alternative"
          : item.reports.worked
            ? "test_assumptions"
            : "avoid_repeat"
        : item.reports.worked
          ? "adapt_and_verify"
          : "unverified",
      ...(alternative ? { alternative_source: alternative.source_work } : {})
    };
  });
}
// Generic chat reply instructions contain no user topic. Only use the
// explicitly selected inbox for those replies. Keep short terms like НДС/API.
const noise = new Set([
  "the",
  "for",
  "and",
  "with",
  "that",
  "this",
  "для",
  "что",
  "как",
  "это",
  "при",
  "или",
  "его",
  "она",
  "надо",
  "если",
  "без",
  "все"
]);
function terms(text: string) {
  const words = normalized(text).match(/[\p{L}\d]{3,}/gu) ?? [];
  return new Set(
    words.filter((w) => !noise.has(w)).map((w) => (/^[а-яё]{6,}$/u.test(w) ? w.slice(0, 5) : w))
  );
}
export function caseRelevance(goal: string, messages: string[]) {
  const chat =
    messages.length > 0 && goal.includes("Ответь на сообщение №") && goal.includes("reply.md");
  const query = terms([...(chat ? [] : [goal]), ...messages].join(" "));
  return (record: Pick<StarsCase, "situation" | "action">) => {
    const words = terms(record.situation + " " + record.action);
    let score = 0;
    for (const word of words) if (query.has(word)) score++;
    return score;
  };
}
export function recallCases(store: ManagerWorkStore, work: ManagerWork) {
  const b = work.dag_binding;
  const grant = b?.organization_communication;
  if (
    !b?.organization_dispatch ||
    !grant?.experience ||
    (b.organization_reassignment && grant.experience !== "network") ||
    work.owner_id !== work.actor_id
  )
    return [];
  const graph = store.dag.get(b.graph_id, work.owner_id);
  const stage = graph?.organization_stage;
  const assigned = stage?.assignments.find((a) => a.node_id === b.node_id);
  const target = b.organization_reassignment ?? assigned;
  if (!stage || !target || graph?.project_id !== work.project_id || graph.archived_at) return [];
  const sources = store.organizationCaseSources(
    work.owner_id,
    work.project_id,
    stage.team_scope,
    stage.organization_version
  );
  if (!sources) return [];
  const { org, canvas, rows } = sources;
  const roles = new Set(
    organizationAssignments(org.team_scope, org.configuration)
      .filter(
        (a) =>
          a.available_for_future_execution && Number(a.effective_autonomy_ceiling.slice(1)) >= 2
      )
      .map((a) => a.assignment_id)
  );
  if (
    !roles.has(target.assignment_id) ||
    !org.configuration.assignments.some(
      (a) => a.id === target.assignment_id && a.participant_id === target.participant_id
    )
  )
    return [];
  const allowed = org.configuration.assignments.filter((a) => roles.has(a.id));
  const distances = networkDistances(
    target.participant_id,
    { ...org.configuration, assignments: allowed },
    canvas,
    new Set(allowed.map((a) => a.participant_id))
  );
  const inbox = store.organizationInbox(
    work.owner_id,
    org,
    target.assignment_id,
    target.participant_id,
    grant.inbox_sequences
  );
  const relevance = caseRelevance(
    work.request.goal,
    inbox.map((m) => m.text)
  );
  const matches: Match[] = [];
  for (const row of rows) {
    const hops = distances.get(row.agent);
    if (hops === undefined || !roles.has(row.assignment) || row.id === work.id) continue;
    // Private experience may never flow into an outward-facing case or message.
    if (grant.experience === "network" ? row.visibility !== "network" : hops !== 0) continue;
    const raw = store.file(row.id, work.owner_id, "stars-case.json");
    const record = raw && parseStarsCase(raw);
    if (!record) continue;
    const score = relevance(record);
    matches.push({ score, entry: { source_work: row.id, author: row.agent, hops, record } });
  }
  return learningExamples(matches);
}
