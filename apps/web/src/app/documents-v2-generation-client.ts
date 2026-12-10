import type { DocumentsV2 } from "@cosmora/contracts";
import type {
  DocumentGenerationPlan,
  DocumentSectionProposal,
  DocumentSelectionProposal,
  DocumentReview,
  ReviewMode,
  ReviewRange
} from "@cosmora/core";
import { documentRequest, documentsBase, jsonRequest } from "./documents-v2-template-client";

export type DocumentSummary = { id: string; revision: number; title: string; updated_at: string };
export type JobSummary = {
  id: string;
  document_id: string;
  revision: number;
  kind: "plan" | "section" | "selection" | "review";
  block_id: string | null;
  status: "running" | "cancelling" | "succeeded" | "failed" | "cancelled";
  error_code: string | null;
  created_at: string;
  updated_at: string;
};
export type JobDetail = JobSummary & {
  result:
    | DocumentGenerationPlan
    | DocumentSectionProposal
    | DocumentSelectionProposal
    | DocumentReview
    | null;
};
export type GenerationStatus = { available: boolean; jobs: JobSummary[] };
export type GenerationSubmission = {
  kind: "plan" | "section" | "selection" | "review";
  body: {
    id: string;
    revision: number;
    brief: string;
    consent: true;
    plan_id?: string;
    block_id?: string;
    approved?: true;
    start_utf16?: number;
    end_utf16?: number;
    mode?: ReviewMode;
    ranges?: ReviewRange[];
    block_offset?: number;
    block_count?: number;
  };
};

export const documentUrl = (projectId: string, id: string) =>
  documentsBase(projectId) + "/documents/" + encodeURIComponent(id);
export const listDocuments = (projectId: string, signal: AbortSignal) =>
  documentRequest<{ documents: DocumentSummary[] }>(documentsBase(projectId) + "/documents", {
    signal
  });
export const readDocument = (projectId: string, id: string, signal: AbortSignal) =>
  documentRequest<DocumentsV2>(documentUrl(projectId, id), { signal });
export const readGenerationStatus = (url: string, signal: AbortSignal) =>
  documentRequest<GenerationStatus>(url, { signal });
export const readGenerationJob = (url: string, id: string, signal: AbortSignal) =>
  documentRequest<JobDetail>(url + "/jobs/" + encodeURIComponent(id), { signal });
export const submitGeneration = (url: string, input: GenerationSubmission, signal: AbortSignal) =>
  documentRequest<JobDetail>(url + "/" + input.kind, jsonRequest("POST", input.body, signal));
export const cancelGeneration = (url: string, id: string, signal: AbortSignal) =>
  documentRequest<JobDetail>(url + "/jobs/" + encodeURIComponent(id), { method: "DELETE", signal });
export const applyGeneration = (
  url: string,
  revision: number,
  ids: string[],
  replaceExisting: boolean,
  signal: AbortSignal
) =>
  documentRequest<DocumentsV2>(
    url + "/apply",
    jsonRequest(
      "POST",
      {
        revision,
        job_ids: ids,
        replace_existing: replaceExisting,
        approved: true
      },
      signal
    )
  );

export function activeGeneration(job: JobSummary) {
  return job.status === "running" || job.status === "cancelling";
}
export function currentGenerationJobs(document: DocumentsV2, jobs: JobSummary[]) {
  return jobs.filter(
    (job) => job.document_id === document.id && job.revision === document.revision
  );
}
/** Only explicitly selected, successful, distinct current-revision targets may be applied. */
export function selectedGenerationJobs(
  document: DocumentsV2,
  jobs: JobSummary[],
  selected: Record<string, string>
) {
  const valid = currentGenerationJobs(document, jobs);
  return Object.entries(selected).flatMap(([blockId, id]) => {
    const target = document.blocks.find(
      (block) => block.id === blockId && block.kind === "paragraph"
    );
    const job = valid.find(
      (candidate) =>
        candidate.id === id &&
        candidate.kind === "section" &&
        candidate.status === "succeeded" &&
        candidate.block_id === blockId
    );
    return target && job && !document.citations.some((citation) => citation.block_id === blockId)
      ? [job.id]
      : [];
  });
}
