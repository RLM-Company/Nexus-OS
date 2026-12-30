import {
  libraryTerms,
  libraryCitation,
  rankLibraryChunks,
  type ResearchDocumentPin,
  type ResearchDocumentEvidence,
  type ResearchRun
} from "@cosmora/core";
import { reviewResearchSources } from "@cosmora/contracts/research-evidence";
import type { DocumentLibraryStore } from "@cosmora/db";
import { documentFragmentHash } from "../document-source-proof.js";

type Scope = Pick<ResearchRun, "project_id" | "owner_id" | "question">;
export class ResearchDocuments {
  constructor(
    private readonly library: DocumentLibraryStore,
    private readonly excluded: (project: string, owner: string) => readonly string[]
  ) {}
  available(project: string, owner: string) {
    const denied = new Set(this.excluded(project, owner));
    return this.library
      .list(project, owner)
      .filter((file) => file.status === "ready" && !denied.has(file.id))
      .map(({ id, name, updated_at }) => ({ id, name, updated_at }));
  }
  pin(scope: Scope, ids: string[]): ResearchDocumentPin[] | null {
    const { project_id: project, owner_id: owner, question } = scope;
    const available = new Map(this.available(project, owner).map((file) => [file.id, file]));
    if (ids.some((id) => !available.has(id))) return null;
    const terms = libraryTerms(question);
    // Rank separately so a large document cannot crowd out a second source.
    return ids.map((id) => ({
      file_id: id,
      updated_at: available.get(id)!.updated_at,
      fragments: rankLibraryChunks(
        this.library.search(project, owner, terms, [id]),
        question,
        2
      ).map((hit) => ({ chunk_id: hit.chunk_id, sha256: documentFragmentHash(hit) }))
    }));
  }
  read(run: ResearchRun): ResearchDocumentEvidence["documents"] | null {
    const { project_id: project, owner_id: owner, question } = run;
    const denied = new Set(this.excluded(project, owner));
    const documents: ResearchDocumentEvidence["documents"] = [];
    for (const pin of run.project_documents ?? []) {
      if (denied.has(pin.file_id)) return null;
      const file = this.library.get(project, owner, pin.file_id);
      if (!file || file.status !== "ready" || file.updated_at !== pin.updated_at) return null;
      const excerpts: ResearchDocumentEvidence["documents"][number]["excerpts"] = [];
      for (const fragment of pin.fragments) {
        const hit = this.library.chunk(project, owner, pin.file_id, fragment.chunk_id);
        if (!hit || documentFragmentHash(hit) !== fragment.sha256) return null;
        // A finding is a literal matching line. Keep the containing chunk intact for verification.
        const lines = hit.content.split(/\r?\n/u);
        const best = rankLibraryChunks(
          lines.map((content, ordinal) => ({ ...hit, content, ordinal })),
          question,
          1
        )[0];
        const finding = (best?.content ?? hit.content).trim();
        excerpts.push({
          ...fragment,
          file_id: pin.file_id,
          ref: "D" + (documents.length + 1) + ":E" + (excerpts.length + 1),
          quote: hit.content,
          citation: libraryCitation(hit),
          finding
        });
      }
      documents.push({ name: file.name, excerpts });
    }
    return documents;
  }
}

/** Documents are never search candidates, URLs for the reader, or part of the gateway prompt. */
export function compareDocuments(
  run: ResearchRun,
  documents: ResearchDocumentEvidence["documents"]
): ResearchDocumentEvidence {
  const review = reviewResearchSources([
    ...documents.map((doc) => ({
      url: "",
      status: "read",
      passages: doc.excerpts.map((item) => item.finding)
    })),
    ...run.sources
  ]);
  const reference = (ref: string) =>
    ref.replace(/^S(\d+)/u, (_, n: string) =>
      Number(n) <= documents.length ? "D" + n : "S" + (Number(n) - documents.length)
    );
  return {
    documents,
    differences: review.differences.flatMap(({ left, right, leftValue, rightValue, unit }) => {
      const a = reference(left),
        b = reference(right);
      return a.startsWith("D") || b.startsWith("D")
        ? [{ left: a, right: b, leftValue, rightValue, unit }]
        : [];
    })
  };
}
