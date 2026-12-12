import { validateWorkDag, type WorkDag, type WorkDagNodeInput } from "@cosmora/contracts";
export { validateWorkDag } from "@cosmora/contracts";
export function projectDagStatuses(graph: WorkDag): WorkDag {
  const next = structuredClone(graph);
  next.execution_waves = computeExecutionWaves(next.nodes);
  const byId = new Map(next.nodes.map((node) => [node.id, node]));
  for (const node of next.nodes) {
    if (
      ["completed", "failed", "cancelled", "running"].includes(node.status) ||
      node.attempts.length
    )
      continue;
    const unmet = node.depends_on.filter(
      (id) => byId.get(id)?.status !== "completed"
    );
    node.blocked_reason =
      next.mode !== "active"
        ? "PROJECT_" + next.mode.toUpperCase()
        : unmet.length
          ? "DEPENDENCIES:" + unmet.join(",")
          : null;
    node.status =
      next.mode === "cancelled" ? "cancelled" : node.blocked_reason ? "blocked" : "pending";
  }
  return next;
}

/** Stable dependency waves. The current executor remains sequential. */
export function computeExecutionWaves(nodes: WorkDagNodeInput[]): string[][] {
  validateWorkDag(nodes);
  // Validation bounds the graph to 32 nodes and rejects cycles/missing edges.
  // Compute each depth once; emitting in input order preserves stable wave order.
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const depths = new Map<string, number>();
  const depth = (id: string): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    let level = 0;
    for (const dependency of byId.get(id)!.depends_on)
      level = Math.max(level, depth(dependency) + 1);
    depths.set(id, level);
    return level;
  };
  const waves: string[][] = [];
  for (const node of nodes) {
    const level = depth(node.id);
    (waves[level] ??= []).push(node.id);
  }
  return waves;
}
