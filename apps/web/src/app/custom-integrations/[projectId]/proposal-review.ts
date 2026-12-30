import type { Review } from "./execution";

export const modeLabels = {
  chat: "Чат Kosmora",
  project_chat: "Чат проекта",
  work: "Koswork",
  koscode: "Koscode",
  stars: "Stars",
  automation: "Автоматизация"
} as const;

export type ProposalEntry = {
  connector_id: string;
  mode: keyof typeof modeLabels;
  subject_id?: string;
  generation: string;
  proposal_id: string;
  variant_count?: number;
  operation_id: string;
};

function validTarget(url: string) {
  try {
    const target = new URL(url);
    return target.protocol === "https:" && !target.username && !target.password;
  } catch {
    return false;
  }
}

// Both inbox and integration settings must check the same scope before showing
// any fields, including when a previous tab has a different project open.
export function matchesReview(project: string, entry: ProposalEntry, value: Review) {
  return (
    value.project_id === project &&
    (value.project_title === undefined || typeof value.project_title === "string") &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 1 &&
    value.generation === entry.generation &&
    value.proposal_id === entry.proposal_id &&
    value.connector_id === entry.connector_id &&
    value.operation_id === entry.operation_id &&
    Object.hasOwn(modeLabels, value.mode) &&
    value.mode === entry.mode &&
    value.subject_id === (entry.subject_id ?? "") &&
    value.execution_authorized === false &&
    !!value.plan &&
    typeof value.plan.method === "string" &&
    validTarget(value.plan.url) &&
    (!value.alternative_plan ||
      (value.alternative_plan.url === value.plan.url &&
        value.alternative_plan.method === value.plan.method)) &&
    (entry.variant_count ?? 1) === (value.alternative_plan ? 2 : 1)
  );
}
