import type { StarsOrganization, OrganizationTaskPlan } from "@cosmora/contracts";

type Team = StarsOrganization & {
  assignments: Array<{
    assignment_id: string;
    available_for_future_execution?: boolean;
    effective_autonomy_ceiling: string;
  }>;
};
export type TrackRecord = { assignment_id: string; topic: string; accepted: boolean };
type Task = { title: string; goal: string; assignment_id: string };
const words = (s: string) =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [])
      .filter(
        (w) =>
          w.length >= 3 &&
          !["для", "или", "это", "the", "and", "задача", "подготовить", "сделать"].includes(w)
      )
      .map((w) => w.slice(0, 5))
  );

export function ownerTrackRecord(team: Team, plans: OrganizationTaskPlan[]): TrackRecord[] {
  const records: TrackRecord[] = [];
  const seen = new Set<string>();
  for (const plan of plans) {
    if (
      plan.team_scope !== team.team_scope ||
      plan.organization_version !== team.version ||
      seen.has(plan.id)
    )
      continue;
    seen.add(plan.id);
    for (const n of plan.input.nodes) {
      const report = plan.reports.find((r) => r.node_id === n.id);
      if (
        report &&
        (report.organization_version !== team.version || report.action !== "accept_report")
      )
        continue;
      records.push({
        assignment_id: n.assignment_id,
        topic: n.title + " " + n.goal,
        accepted: !!report
      });
    }
  }
  return records;
}

export function rankExecutors(
  team: Team,
  query: string,
  records: TrackRecord[],
  reserved: Task[] = [],
  allowed?: Set<string>
) {
  const tokens = words(query);
  const overlap = (s: string) => [...words(s)].filter((t) => tokens.has(t)).length;
  const people = new Map(team.configuration.participants.map((p) => [p.id, p]));
  const effective = new Map(team.assignments.map((a) => [a.assignment_id, a]));
  const history = new Map<string, { accepted: number; similar: number; open: number }>();
  for (const item of records) {
    const counts = history.get(item.assignment_id) ?? { accepted: 0, similar: 0, open: 0 };
    if (item.accepted) {
      counts.accepted++;
      if (overlap(item.topic)) counts.similar++;
    } else counts.open++;
    history.set(item.assignment_id, counts);
  }
  return team.configuration.assignments
    .flatMap((a) => {
      const p = people.get(a.participant_id);
      const grant = effective.get(a.id);
      if (
        (allowed && !allowed.has(a.id)) ||
        a.role !== "executor" ||
        p?.kind !== "agent" ||
        p.archived ||
        (p.status ?? "active") !== "active" ||
        (a.status ?? "active") !== "active" ||
        !grant?.available_for_future_execution ||
        !/^A[2-6]$/.test(grant.effective_autonomy_ceiling)
      )
        return [];
      const { accepted = 0, similar = 0, open = 0 } = history.get(a.id) ?? {};
      const load = open + reserved.filter((n) => n.assignment_id === a.id).length;
      const fit = overlap(a.title + " " + (p.agent_profile?.function ?? ""));
      const score = 4 * Math.min(4, fit) + 3 * Math.min(3, similar) - Math.min(4, load);
      return [{ assignment_id: a.id, fit, similar, accepted, load, score }];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.fit - a.fit ||
        a.load - b.load ||
        a.assignment_id.localeCompare(b.assignment_id)
    );
}
