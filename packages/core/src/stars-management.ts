import { createHash } from "node:crypto";
import type {
  AutonomyLevel,
  ManagementChange,
  ManagementProposal,
  ManagementProposalInput,
  ManagementTemplate,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import {
  organizationAssignments,
  StarsOrganizationValidationError,
  validateOrganizationRevision
} from "./stars-organization.js";

type Template = Exclude<ManagementTemplate, "auto">;
type Role = { title: string; instructions: string };
const specialists: Record<Template, Role[]> = {
  development: [
    { title: "Архитектор", instructions: "Проектировать решения, описывать интерфейсы и риски." },
    { title: "Разработчик", instructions: "Реализовывать согласованные изменения с тестами." },
    { title: "Проверяющий", instructions: "Независимо проверять результат и сообщать о дефектах." }
  ],
  operations: [
    {
      title: "Операционный аналитик",
      instructions: "Следить за задачами и отклонениями, готовить сводки."
    },
    {
      title: "Финансовый аналитик",
      instructions: "Сверять показатели и расходы; не совершать платежи."
    }
  ],
  marketing: [
    {
      title: "Маркетолог",
      instructions: "Исследовать аудиторию и предлагать кампании; не публиковать без разрешения."
    },
    {
      title: "Контент-специалист",
      instructions: "Готовить материалы и проверять их соответствие брифу."
    }
  ],
  research: [
    {
      title: "Исследователь",
      instructions: "Собирать проверяемые источники и фиксировать происхождение сведений."
    },
    {
      title: "Аналитик",
      instructions: "Сопоставлять данные, отмечать неопределённость и формировать выводы."
    }
  ]
};

const hash = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonical(record[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value) ?? "null";
}
const fail = (): never => {
  throw new StarsOrganizationValidationError();
};
const rank = (level: AutonomyLevel) => Number(level.slice(1));
const cap = (level: AutonomyLevel): AutonomyLevel => (rank(level) > 2 ? "A2" : level);
const chooseTemplate = (brief: string): Template => {
  const lower = brief.toLocaleLowerCase("ru");
  if (/разработ|програм|приложен|сайт|software|developer/u.test(lower)) return "development";
  if (/маркет|реклам|контент|marketing/u.test(lower)) return "marketing";
  if (/исследован|исследоват|research/u.test(lower)) return "research";
  return "operations";
};

function buildTemplate(
  current: StarsOrganization,
  input: Extract<ManagementProposalInput, { source: "template" }>
) {
  if (!input.brief.trim() || !input.department_name.trim()) return fail();
  const configuration = structuredClone(current.configuration);
  const template = input.template === "auto" ? chooseTemplate(input.brief) : input.template;
  const seed = canonical([current.team_scope, current.version, input]);
  const id = (suffix: string) => "m-" + hash(seed + ":" + suffix).slice(0, 40);
  if (input.parent_id !== null && !configuration.departments.some((d) => d.id === input.parent_id))
    return fail();
  const ancestors = new Set<string>();
  let cursor = input.parent_id;
  while (cursor !== null) {
    if (ancestors.has(cursor)) return fail();
    ancestors.add(cursor);
    cursor = configuration.departments.find((d) => d.id === cursor)?.parent_id ?? null;
  }
  const observations = organizationAssignments(current.team_scope, configuration);
  const leads = configuration.assignments.filter(
    (a) =>
      a.role !== "executor" &&
      ancestors.has(a.department_id) &&
      observations.some((o) => o.assignment_id === a.id && o.available_for_future_execution)
  );
  // Prefer an explicitly accountable chief. Never invent a reporting edge to
  // a sibling or inactive manager; the owner may set a different one later.
  const manager =
    leads.find((a) => a.role === "chief") ?? (leads.length === 1 ? leads[0] : undefined);
  const dept = id("department");
  const autonomy = cap(configuration.autonomy);
  configuration.departments.push({
    id: dept,
    name: input.department_name.trim(),
    parent_id: input.parent_id,
    autonomy
  });
  const roles = [
    {
      title: "Менеджер подразделения",
      instructions: "Распределять задачи, контролировать результаты и готовить отчёты."
    },
    ...specialists[template]
  ];
  for (const [index, role] of roles.entries()) {
    const participant = id("participant-" + index);
    configuration.participants.push({
      id: participant,
      name: role.title,
      kind: "agent",
      autonomy,
      status: "active",
      agent_profile: {
        function: role.title,
        behavior: "Проверяемый исполнитель",
        instructions: role.instructions,
        lifetime: "permanent"
      }
    });
    configuration.assignments.push({
      id: id("assignment-" + index),
      participant_id: participant,
      department_id: dept,
      manager_assignment_id: index === 0 ? (manager?.id ?? null) : id("assignment-0"),
      role:
        index === 0 ? (configuration.assignments.length === 0 ? "chief" : "manager") : "executor",
      title: role.title,
      autonomy,
      status: "active",
      instructions: role.instructions
    });
  }
  return { configuration, template };
}

function differences(
  previous: StarsOrganizationInput,
  next: StarsOrganizationInput
): ManagementChange[] {
  const changes: ManagementChange[] = [];
  if (previous.name !== next.name)
    changes.push({
      kind: "organization",
      operation: "update",
      id: "organization",
      name: next.name,
      fields: ["name"]
    });
  function compare<T extends { id: string }>(
    kind: ManagementChange["kind"],
    old: T[],
    fresh: T[],
    title: (item: T) => string
  ) {
    const before = new Map(old.map((item) => [item.id, item]));
    for (const item of fresh) {
      const prior = before.get(item.id);
      if (!prior) {
        changes.push({
          kind,
          operation: "add",
          id: item.id,
          name: title(item),
          fields: Object.keys(item).sort()
        });
        continue;
      }
      const a = prior as Record<string, unknown>;
      const b = item as Record<string, unknown>;
      const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter((key) => canonical(a[key]) !== canonical(b[key]))
        .sort();
      if (fields.length)
        changes.push({ kind, operation: "update", id: item.id, name: title(item), fields });
    }
  }
  compare("department", previous.departments, next.departments, (d) => d.name);
  compare("participant", previous.participants, next.participants, (p) => p.name);
  compare("assignment", previous.assignments, next.assignments, (a) => a.title);
  return changes;
}

/** Management proposals are untrusted metadata, never a capability grant.
 * Authority-expanding edits are reserved for the existing explicit owner editor. */
export function proposeOrganizationManagement(
  current: StarsOrganization,
  input: ManagementProposalInput
): ManagementProposal {
  const previous = current.configuration;
  const candidate =
    input.source === "template"
      ? buildTemplate(current, input)
      : { configuration: input.configuration, template: null };
  const next = candidate.configuration;
  const oldViews = organizationAssignments(current.team_scope, previous);
  const newViews = organizationAssignments(current.team_scope, next);
  validateOrganizationRevision(previous, next);
  if (next.autonomy !== previous.autonomy) return fail();
  for (const group of ["departments", "participants", "assignments"] as const) {
    const old = new Map(previous[group].map((item) => [item.id, item]));
    for (const item of next[group]) {
      const before = old.get(item.id);
      if (rank(item.autonomy) > rank(before?.autonomy ?? cap(previous.autonomy))) return fail();
    }
  }
  const oldById = new Map(oldViews.map((item) => [item.assignment_id, item]));
  for (const item of newViews) {
    const prior = oldById.get(item.assignment_id);
    if (
      prior &&
      (rank(item.effective_autonomy_ceiling) > rank(prior.effective_autonomy_ceiling) ||
        (!prior.available_for_future_execution && item.available_for_future_execution))
    )
      return fail();
  }
  // Real users and invitations are not part of this management slice.
  for (const person of next.participants.filter((p) => p.kind === "human")) {
    if (canonical(person) !== canonical(previous.participants.find((p) => p.id === person.id)))
      return fail();
    const before = previous.assignments.filter((a) => a.participant_id === person.id);
    const after = next.assignments.filter((a) => a.participant_id === person.id);
    if (canonical(before) !== canonical(after)) return fail();
  }
  const changes = differences(previous, next);
  if (!changes.length) return fail();
  return {
    proposal_id: hash(canonical([current.team_scope, current.version, input.source, next])),
    team_scope: current.team_scope,
    base_version: current.version,
    source: input.source,
    template: candidate.template,
    configuration: next,
    changes,
    execution_enabled: false,
    requires_owner_confirmation: true
  };
}
