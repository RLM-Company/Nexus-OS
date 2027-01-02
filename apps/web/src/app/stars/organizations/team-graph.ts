import type { AutonomyLevel, OrganizationCanvas, StarsOrganizationInput } from "@cosmora/contracts";

export const permissionLabels = [
  "Только наблюдение",
  "Предлагать действия",
  "Работать с подтверждением",
  "Работать в разрешённой области",
  "Самостоятельно по правилам",
  "Управлять задачами команды",
  "Максимальная автономность"
];
export const levelNumber = (level: AutonomyLevel) => Number(level.slice(1));
export type TeamPlanet = OrganizationCanvas["nodes"][number] & {
  name: string;
  function: string;
  kind: "agent" | "human";
  status: "active" | "paused";
  assignments: StarsOrganizationInput["assignments"];
  autonomy: AutonomyLevel;
};
/** One planet per principal. Jobs never become duplicate agents. */
export function teamPlanets(
  input: StarsOrganizationInput,
  canvas: OrganizationCanvas
): TeamPlanet[] {
  const active = input.participants.filter((p) => p.status !== "retired" && !p.archived);
  const chiefId = input.assignments.find(
    (a) =>
      a.role === "chief" &&
      a.status !== "retired" &&
      !input.participants.find((p) => p.id === a.participant_id)?.archived
  )?.participant_id;
  const ordered = [...active].sort((a, b) => Number(b.id === chiefId) - Number(a.id === chiefId));
  const nodes = ordered.map((p, i): TeamPlanet => {
    const assignments = input.assignments.filter(
      (a) => a.participant_id === p.id && a.status !== "retired"
    );
    const saved = canvas.nodes.find((n) => n.participant_id === p.id);
    const angle =
      -Math.PI / 2 + (Math.PI * 2 * Math.max(0, i - 1)) / Math.max(1, ordered.length - 1);
    return {
      participant_id: p.id,
      name: p.name,
      function: p.agent_profile?.function ?? assignments[0]?.title ?? "Участник",
      kind: p.kind,
      status: p.status === "paused" ? "paused" : "active",
      assignments,
      autonomy: p.autonomy,
      x: i === 0 ? 500 : 500 + Math.cos(angle) * (270 + Math.floor((i - 1) / 10) * 110),
      y: i === 0 ? 350 : 350 + Math.sin(angle) * (215 + Math.floor((i - 1) / 10) * 90),
      color: ["sand", "ice", "blue", "slate"][i % 4] as TeamPlanet["color"],
      satellite_of: null,
      ...saved,
      ...(p.appearance ? { color: p.appearance.planet_color } : {})
    };
  });
  for (const node of nodes) {
    if (
      !node.satellite_of &&
      input.participants.find((p) => p.id === node.participant_id)?.agent_profile?.lifetime ===
        "temporary"
    ) {
      const assignment = node.assignments.find((a) => a.manager_assignment_id);
      node.satellite_of =
        input.assignments.find((a) => a.id === assignment?.manager_assignment_id)?.participant_id ??
        null;
    }
    if (node.satellite_of && !nodes.some((n) => n.participant_id === node.satellite_of))
      node.satellite_of = null;
    if (node.satellite_of && !canvas.nodes.some((n) => n.participant_id === node.participant_id)) {
      const parent = nodes.find((n) => n.participant_id === node.satellite_of)!;
      const siblings = nodes.filter((n) => n.satellite_of === node.satellite_of);
      const index = siblings.findIndex((n) => n.participant_id === node.participant_id);
      const angle = index * 1.7;
      node.x = parent.x + Math.cos(angle) * 133;
      node.y = parent.y + Math.sin(angle) * 133;
    }
  }
  return nodes;
}
export function reportingEdges(input: StarsOrganizationInput) {
  const seen = new Set<string>();
  const participants = new Map(input.participants.map((p) => [p.id, p]));
  return input.assignments.flatMap((a) => {
    const manager = input.assignments.find(
      (m) =>
        m.id === a.manager_assignment_id &&
        m.status !== "retired" &&
        !participants.get(m.participant_id)?.archived
    );
    const key = `${manager?.participant_id}:${a.participant_id}`;
    if (
      a.status === "retired" ||
      participants.get(a.participant_id)?.archived ||
      !manager ||
      manager.participant_id === a.participant_id ||
      seen.has(key)
    )
      return [];
    seen.add(key);
    return [
      {
        id: "report-" + a.id,
        from: manager.participant_id,
        to: a.participant_id,
        kind: "report" as const,
        label: "Подчинение"
      }
    ];
  });
}
export function quickAgent(
  input: StarsOrganizationInput,
  fields: {
    id: string;
    assignmentId: string;
    departmentId: string;
    name: string;
    role: string;
    manager: string;
    autonomy: AutonomyLevel;
    instructions: string;
    satellite: boolean;
  }
): StarsOrganizationInput {
  if (!fields.name.trim() || !fields.role.trim()) throw Error("Укажите имя и назначение агента.");
  if (input.participants.length >= 256 || input.assignments.length >= 512)
    throw Error("Достигнут предел структуры команды.");
  if (
    input.participants.some(
      (p) =>
        p.status !== "retired" &&
        p.name.trim().toLocaleLowerCase() === fields.name.trim().toLocaleLowerCase()
    )
  )
    throw Error("Агент с таким именем уже есть.");
  const manager = input.assignments.find(
    (a) =>
      a.id === fields.manager &&
      a.status !== "retired" &&
      !input.participants.find((p) => p.id === a.participant_id)?.archived
  );
  if (fields.manager && !manager) throw Error("Выберите действующего руководителя.");
  if (fields.satellite && !manager) throw Error("Субагенту нужен руководитель.");
  const departmentId =
    manager?.department_id ??
    input.departments.find((d) => d.parent_id === null)?.id ??
    fields.departmentId;
  return {
    ...input,
    departments: input.departments.length
      ? input.departments
      : [{ id: departmentId, name: "Команда", parent_id: null, autonomy: input.autonomy }],
    participants: [
      ...input.participants,
      {
        id: fields.id,
        name: fields.name.trim(),
        kind: "agent",
        status: "active",
        autonomy: fields.autonomy,
        agent_profile: {
          function: fields.role.trim(),
          behavior: "Выполняй свою роль, сотрудничай с командой и соблюдай разрешения владельца.",
          instructions: fields.instructions,
          lifetime: fields.satellite ? "temporary" : "permanent"
        }
      }
    ],
    assignments: [
      ...input.assignments.map((a) =>
        a.id === manager?.id && a.role === "executor" ? { ...a, role: "manager" as const } : a
      ),
      {
        id: fields.assignmentId,
        participant_id: fields.id,
        department_id: departmentId,
        manager_assignment_id: manager?.id ?? null,
        title: fields.role.trim(),
        role:
          !input.assignments.some(
            (a) =>
              a.status !== "retired" &&
              a.role === "chief" &&
              !input.participants.find((p) => p.id === a.participant_id)?.archived
          ) && !manager
            ? "chief"
            : "executor",
        status: "active",
        autonomy: fields.autonomy
      }
    ]
  };
}

/** Clone an agent's configuration into a new, initially paused principal.
 * Runtime history, memory, conversations, task history and per-agent budget
 * limits are deliberately not copied. A copied chief becomes an executor. */
export function copyAgent(
  input: StarsOrganizationInput,
  participantId: string,
  createId: () => string = () => crypto.randomUUID()
): StarsOrganizationInput {
  const source = input.participants.find(
    (participant) =>
      participant.id === participantId && participant.status !== "retired" && !participant.archived
  );
  if (!source || source.kind !== "agent") throw Error("Выберите действующего ИИ-агента.");
  const sourceAssignments = input.assignments.filter(
    (assignment) => assignment.participant_id === participantId && assignment.status !== "retired"
  );
  if (!sourceAssignments.length) throw Error("У агента нет активных должностей для копирования.");
  if (input.participants.length >= 256 || input.assignments.length + sourceAssignments.length > 512)
    throw Error("Достигнут предел структуры команды.");

  const usedIds = new Set([
    ...input.participants.map((participant) => participant.id),
    ...input.assignments.map((assignment) => assignment.id)
  ]);
  const nextId = () => {
    const id = createId();
    if (!id || usedIds.has(id) || !/^[A-Za-z0-9_-]{1,80}$/.test(id))
      throw Error("Не удалось создать уникальный идентификатор копии.");
    usedIds.add(id);
    return id;
  };
  const copiedParticipantId = nextId();
  const baseName = source.name.trim() || "Агент";
  const names = new Set(
    input.participants.map((participant) => participant.name.trim().toLocaleLowerCase())
  );
  const copyName = (index: number) => {
    const suffix = index === 1 ? " (копия)" : ` (копия ${index})`;
    return baseName.slice(0, 120 - suffix.length).trimEnd() + suffix;
  };
  let name = copyName(1);
  for (let index = 2; names.has(name.toLocaleLowerCase()); index++) {
    name = copyName(index);
  }
  const profile = source.agent_profile
    ? {
        ...source.agent_profile,
        ...(source.agent_profile.communication
          ? { communication: { ...source.agent_profile.communication } }
          : {})
      }
    : {
        function: sourceAssignments[0]!.title,
        behavior: "Выполняй свою роль и соблюдай разрешения владельца.",
        instructions: "",
        lifetime: "permanent" as const
      };

  return {
    ...input,
    participants: [
      ...input.participants,
      {
        id: copiedParticipantId,
        name,
        kind: "agent",
        autonomy: source.autonomy,
        status: "paused",
        ...(source.appearance ? { appearance: { ...source.appearance } } : {}),
        ...(source.initiative_policy ? { initiative_policy: source.initiative_policy } : {}),
        agent_profile: profile
      }
    ],
    assignments: [
      ...input.assignments,
      ...sourceAssignments.map((assignment) => ({
        ...assignment,
        id: nextId(),
        participant_id: copiedParticipantId,
        role: assignment.role === "chief" ? ("executor" as const) : assignment.role,
        status: assignment.status ?? "active"
      }))
    ]
  };
}

/** Retirement retains immutable principals and every historical assignment. */
export function retireAgent(
  input: StarsOrganizationInput,
  id: string,
  replacementId: string
): StarsOrganizationInput {
  const old = input.participants.find((p) => p.id === id && p.status !== "retired");
  if (!old) throw Error("Агент уже недоступен. Обновите команду.");
  const removed = input.assignments.filter(
    (a) => a.participant_id === id && a.status !== "retired"
  );
  const removedIds = new Set(removed.map((a) => a.id));
  const children = input.assignments.filter(
    (a) =>
      a.status !== "retired" &&
      a.participant_id !== id &&
      removedIds.has(a.manager_assignment_id ?? "")
  );
  const candidate = input.participants.find(
    (p) =>
      p.id === replacementId &&
      p.kind === "agent" &&
      !p.archived &&
      (p.status ?? "active") === "active"
  );
  const replacement =
    children.length && candidate
      ? input.assignments.find(
          (a) =>
            a.participant_id === candidate.id &&
            (a.status ?? "active") === "active" &&
            a.participant_id !== id &&
            a.department_id === children[0]!.department_id
        )
      : undefined;
  if (children.length && !replacement)
    throw Error("Выберите действующую замену в подразделении подчинённых.");
  // A direct successor inherits the vacated reporting line. An existing
  // supervisor keeps their own chain, including any tighter autonomy ceiling.
  const vacated = removed.find((r) => r.id === replacement?.manager_assignment_id);
  if (replacement && !vacated) {
    let cursor = replacement.manager_assignment_id;
    const visited = new Set<string>();
    while (cursor) {
      if (visited.has(cursor) || removedIds.has(cursor))
        throw Error(
          "Нельзя передать команду косвенному подчинённому. Сначала измените подчинение."
        );
      visited.add(cursor);
      cursor = input.assignments.find((a) => a.id === cursor)?.manager_assignment_id ?? null;
    }
  }
  // Cross-department reparenting cannot silently change an assignment's data scope.
  if (replacement && children.some((a) => a.department_id !== replacement.department_id))
    throw Error(
      "Для разных подразделений сначала переназначьте руководителей в расширенной структуре."
    );
  return {
    ...input,
    participants: input.participants.map((p) =>
      p.id === id ? { ...p, status: "retired", archived: false } : p
    ),
    assignments: input.assignments.map((a) =>
      removedIds.has(a.id)
        ? { ...a, status: "retired" }
        : replacement && a.id === replacement.id
          ? {
              ...a,
              role: vacated?.role === "chief" || a.role === "chief" ? "chief" : "manager",
              manager_assignment_id: vacated
                ? vacated.manager_assignment_id
                : a.manager_assignment_id
            }
          : children.some((c) => c.id === a.id)
            ? { ...a, manager_assignment_id: replacement!.id }
            : a
    )
  };
}
