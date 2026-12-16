import {
  isStarsOrganizationInput,
  isStarsOrganizationScope,
  type AutonomyLevel,
  type StarsOrganizationInput
} from "@cosmora/contracts";

export class StarsOrganizationValidationError extends Error {
  constructor() {
    super("INVALID_ORGANIZATION");
  }
}

const invalid = (): never => {
  throw new StarsOrganizationValidationError();
};
function index<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const result = new Map(items.map((item) => [item.id, item]));
  if (result.size !== items.length) invalid();
  return result;
}
const ceiling = (...levels: AutonomyLevel[]): AutonomyLevel =>
  `A${Math.min(...levels.map((level) => Number(level.slice(1))))}` as AutonomyLevel;

/** Validate a draft. Human roster positions are not accepted account memberships. */
export function organizationAssignments(teamScope: string, input: StarsOrganizationInput) {
  if (!isStarsOrganizationScope(teamScope) || !isStarsOrganizationInput(input)) return invalid();
  // Bound embedded avatar storage across every roster snapshot.
  if (
    input.participants.reduce(
      (sum, p) => sum + (p.appearance?.skin.startsWith("data:") ? p.appearance.skin.length : 0),
      0
    ) > 262144
  )
    return invalid();
  const departments = index(input.departments);
  const participants = index(input.participants);
  const assignments = index(input.assignments);
  if (
    !input.name.trim() ||
    [...departments.values(), ...participants.values()].some((x) => !x.name.trim())
  )
    return invalid();
  const ancestry = new Map<string, Set<string>>();
  const departmentLevels = new Map<string, AutonomyLevel>();
  for (const department of departments.values()) {
    const chain = new Set<string>();
    let cursor: typeof department | undefined = department;
    let limit = input.autonomy;
    while (cursor) {
      if (chain.has(cursor.id)) return invalid();
      chain.add(cursor.id);
      limit = ceiling(limit, cursor.autonomy);
      if (cursor.parent_id === null) break;
      cursor = departments.get(cursor.parent_id);
      if (!cursor) return invalid();
    }
    ancestry.set(department.id, chain);
    departmentLevels.set(department.id, limit);
  }
  for (const participant of participants.values()) {
    if (
      participant.kind === "human" &&
      (participant.agent_profile ||
        participant.archived ||
        participant.appearance ||
        participant.initiative_policy)
    )
      return invalid();
    if (
      participant.agent_profile &&
      (!participant.agent_profile.function.trim() || !participant.agent_profile.behavior.trim())
    )
      return invalid();
    if (participant.archived) {
      const archivedPositions = new Set(
        input.assignments
          .filter(
            (assignment) =>
              assignment.participant_id === participant.id && assignment.status !== "retired"
          )
          .map((assignment) => assignment.id)
      );
      if (
        input.assignments.some(
          (assignment) =>
            assignment.status !== "retired" &&
            !participants.get(assignment.participant_id)?.archived &&
            assignment.manager_assignment_id !== null &&
            archivedPositions.has(assignment.manager_assignment_id)
        )
      )
        return invalid();
    }
  }
  const uniquePositions = new Set<string>();
  if (
    input.assignments.filter(
      (a) =>
        a.role === "chief" &&
        a.status !== "retired" &&
        !participants.get(a.participant_id)?.archived
    ).length > 1
  )
    return invalid();
  for (const assignment of assignments.values()) {
    const department = departments.get(assignment.department_id);
    const participant = participants.get(assignment.participant_id);
    if (!department || !participant || !assignment.title.trim()) return invalid();
    const position = JSON.stringify([assignment.participant_id, assignment.department_id]);
    if (assignment.status !== "retired") {
      if (uniquePositions.has(position) || participant.status === "retired") return invalid();
      uniquePositions.add(position);
    }
    if (assignment.role === "chief" && assignment.manager_assignment_id !== null) return invalid();
    if (assignment.manager_assignment_id === null) continue;
    const manager = assignments.get(assignment.manager_assignment_id);
    if (
      !manager ||
      manager.role === "executor" ||
      manager.participant_id === assignment.participant_id ||
      !ancestry.get(assignment.department_id)?.has(manager.department_id)
    )
      return invalid();
  }
  return input.assignments.map((assignment) => {
    const seen = new Set<string>();
    const seenParticipants = new Set<string>();
    let cursor: typeof assignment | undefined = assignment;
    let limit = input.autonomy;
    let available = true;
    while (cursor) {
      if (seen.has(cursor.id) || seenParticipants.has(cursor.participant_id)) return invalid();
      seen.add(cursor.id);
      seenParticipants.add(cursor.participant_id);
      const person = participants.get(cursor.participant_id)!;
      if (
        (cursor.status ?? "active") !== "active" ||
        (person.status ?? "active") !== "active" ||
        person.archived
      )
        available = false;
      limit = ceiling(
        limit,
        cursor.autonomy,
        participants.get(cursor.participant_id)!.autonomy,
        departmentLevels.get(cursor.department_id)!
      );
      cursor =
        cursor.manager_assignment_id === null
          ? undefined
          : assignments.get(cursor.manager_assignment_id);
    }
    return {
      assignment_id: assignment.id,
      effective_autonomy_ceiling: available ? limit : ("A0" as const),
      available_for_future_execution: available,
      scope_key: JSON.stringify([
        teamScope,
        assignment.department_id,
        assignment.participant_id,
        assignment.id
      ])
    };
  });
}

/** Existing identifiers must never silently acquire a new principal or data scope.
 * Retired records remain tombstones; no runtime rights are created here. */
export function validateOrganizationRevision(
  previous: StarsOrganizationInput,
  next: StarsOrganizationInput
): void {
  const departments = index(next.departments);
  const participants = index(next.participants);
  const assignments = index(next.assignments);
  for (const old of previous.departments) if (!departments.has(old.id)) invalid();
  for (const old of previous.participants) {
    const updated = participants.get(old.id);
    if (
      !updated ||
      updated.kind !== old.kind ||
      (old.status === "retired" && updated.status !== "retired")
    )
      invalid();
  }
  for (const old of previous.assignments) {
    const updated = assignments.get(old.id);
    if (
      !updated ||
      updated.participant_id !== old.participant_id ||
      updated.department_id !== old.department_id ||
      (old.status === "retired" && updated.status !== "retired")
    )
      invalid();
  }
}
