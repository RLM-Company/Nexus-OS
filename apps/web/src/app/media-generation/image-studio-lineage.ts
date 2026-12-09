import type { MediaJob } from "./media-panel";
export type ImageLineage = { job: MediaJob; depth: number; missingParent: boolean };
const parent = (job: MediaJob) =>
  typeof job.parameters?.source_job_id === "string" ? job.parameters.source_job_id : null;
export function imageLineage(jobs: readonly MediaJob[]): ImageLineage[] {
  const images = jobs.filter((job) => job.kind === "image" && job.status === "done" && job.asset);
  const byId = new Map(images.map((job) => [job.id, job]));
  const children = new Map<string, MediaJob[]>();
  const roots: MediaJob[] = [];
  for (const job of images) {
    const source = parent(job);
    if (!source || source === job.id || !byId.has(source)) {
      roots.push(job);
      continue;
    }
    const entries = children.get(source) ?? [];
    entries.push(job);
    children.set(source, entries);
  }
  const seen = new Set<string>(),
    result: ImageLineage[] = [];
  const walk = (job: MediaJob, depth: number, orphan = false) => {
    if (seen.has(job.id)) return;
    seen.add(job.id);
    result.push({ job, depth, missingParent: orphan });
    for (const child of children.get(job.id) ?? []) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0, Boolean(parent(root)));
  // Legacy/corrupt cyclic metadata never hangs or invents a parent.
  for (const job of images) if (!seen.has(job.id)) walk(job, 0, true);
  return result;
}
