import { scoreConnectorTask } from "@cosmora/core/integrations-browser";

type Action = { id: string; method: string; path: string; exact_auth?: unknown };
type Access = {
  connector_id: string;
  mode: string;
  subject_id?: string;
  operations: string[];
  available: boolean;
};

// Match the server's 8-operation cap, excluding only the grant being replaced.
export function proposalCapacity(
  grants: readonly Access[],
  connector: string,
  mode: string,
  subject: string
) {
  const active = grants.filter(
    (grant) => grant.available && grant.mode === mode && (grant.subject_id ?? "") === subject
  );
  const others = active.filter((grant) => grant.connector_id !== connector);
  const used = others.reduce((sum, g) => sum + g.operations.length, 0);
  return {
    others,
    used,
    remaining: Math.max(0, 8 - used),
    previous: active.find((g) => g.connector_id === connector)
  };
}

export function suggestActions<T extends Action>(operations: readonly T[], task: string) {
  const score = scoreConnectorTask(task);
  return operations
    .flatMap((operation) => {
      const weight = operation.exact_auth ? score(operation) : 0;
      return weight ? [{ operation, weight }] : [];
    })
    .sort((a, b) => b.weight - a.weight)
    .map((x) => x.operation);
}
