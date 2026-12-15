import type { StarsOrganizationInput } from "@cosmora/contracts";

export type Department = StarsOrganizationInput["departments"][number];
export type Assignment = StarsOrganizationInput["assignments"][number];
export type Participant = StarsOrganizationInput["participants"][number];

/** Stable, bounded view of a hierarchy, including unsaved invalid drafts.
 * Every department is shown once, even if a draft contains a cycle or orphan.
 * The server remains the only structural authority. */
export function departmentRows(departments: readonly Department[]) {
  const unique = new Map(departments.map((item) => [item.id, item]));
  const children = new Map<string | null, Department[]>();
  for (const item of unique.values()) {
    const parent = item.parent_id !== null && !unique.has(item.parent_id) ? null : item.parent_id;
    const list = children.get(parent) ?? [];
    list.push(item);
    children.set(parent, list);
  }
  const seen = new Set<string>();
  const rows: Array<{ department: Department; depth: number }> = [];
  function visit(item: Department, depth: number) {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    rows.push({ department: item, depth });
    for (const child of children.get(item.id) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const item of unique.values()) visit(item, 0);
  return rows;
}

export const newId = (): string => crypto.randomUUID();

export function eligibleManagers(input: StarsOrganizationInput, assignment: Assignment) {
  const ancestors = new Set<string>();
  let id: string | null = assignment.department_id;
  while (id !== null && !ancestors.has(id)) {
    ancestors.add(id);
    id = input.departments.find((d) => d.id === id)?.parent_id ?? null;
  }
  return input.assignments.filter(
    (candidate) =>
      candidate.id !== assignment.id &&
      candidate.participant_id !== assignment.participant_id &&
      candidate.role !== "executor" &&
      candidate.status !== "retired" &&
      !input.participants.find((p) => p.id === candidate.participant_id)?.archived &&
      ancestors.has(candidate.department_id)
  );
}
