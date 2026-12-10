import type { StreamEvent } from "@cosmora/contracts";

type Progress = Extract<StreamEvent, { type: "run.progress" }>;
type Stage = Progress["data"]["stage"];
// Ephemeral, store-instance scoped. No arguments, source content or provider internals.
const stores = new WeakMap<object, Map<string, Progress>>();
const keyFor = (owner: string, run: string) => JSON.stringify([owner, run]);

export function recordRunProgress(store: object, owner: string, run: string, stage: Stage): void {
  let records = stores.get(store);
  if (!records) {
    records = new Map();
    stores.set(store, records);
  }
  const key = keyFor(owner, run);
  if (!records.has(key) && records.size >= 128) return;
  const sequence = (records.get(key)?.data.sequence ?? 0) + 1;
  records.set(key, { type: "run.progress", data: { run_id: run, sequence, stage } });
}

export function readRunProgress(store: object, owner: string, run: string): Progress | undefined {
  return stores.get(store)?.get(keyFor(owner, run));
}

export function clearRunProgress(store: object, owner: string, run: string): void {
  stores.get(store)?.delete(keyFor(owner, run));
}
