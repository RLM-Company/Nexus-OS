import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DocumentGenerationStore,
  DocumentsV2Store,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { instantiateDocumentTemplate, generationTargets } from "@cosmora/core";
import { DocumentsV2GenerationService } from "../src/documents-v2-generation-service.js";

describe("Documents V2 generation jobs", () => {
  let db: ReturnType<typeof openDatabase>;
  let documents: DocumentsV2Store;
  let jobs: DocumentGenerationStore;
  const scope = { project_id: "p", owner_id: "owner" };
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    documents = new DocumentsV2Store(db.sqlite);
    jobs = new DocumentGenerationStore(db.sqlite, documents);
  });
  afterEach(() => db.close());
  it("persists one plan and section result without repeated dispatch or mutation", async () => {
    const doc = documents.create(
      scope,
      instantiateDocumentTemplate({
        template_id: "academic-essay",
        template_revision: 1,
        title: "Тест"
      })
    );
    let calls = 0;
    const targets = generationTargets(doc);
    const service = new DocumentsV2GenerationService(
      documents,
      jobs,
      () => {
        calls++;
        return Promise.resolve(
          JSON.stringify(
            calls === 1
              ? targets.map((target) => ({
                  block_id: target.block_id,
                  heading: target.heading,
                  instruction: "Черновик"
                }))
              : { block_id: targets[0]!.block_id, paragraphs: ["Текст"] }
          )
        );
      },
      () => true
    );
    const input = {
      id: randomUUID(),
      document_id: doc.id,
      revision: 1,
      brief: "Тема",
      consent: true as const
    };
    expect(service.startPlan(scope, input).status).toBe("running");
    service.startPlan(scope, input);
    await expect.poll(() => jobs.get(scope, doc.id, input.id).status).toBe("succeeded");
    expect(calls).toBe(1);
    expect(service.startPlan(scope, input).status).toBe("succeeded");
    const section = {
      ...input,
      id: randomUUID(),
      plan_id: input.id,
      block_id: targets[0]!.block_id,
      approved: true as const
    };
    service.startSection(scope, section);
    await expect.poll(() => jobs.get(scope, doc.id, section.id).status).toBe("succeeded");
    expect(documents.get(scope, doc.id)).toEqual(doc);
    expect(calls).toBe(2);
    await service.stop();
  });
  it("requires dispatch policy even with explicit consent", () => {
    const doc = documents.create(
      scope,
      instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: "Тест" })
    );
    const service = new DocumentsV2GenerationService(
      documents,
      jobs,
      () => Promise.reject(Error("unexpected")),
      () => false
    );
    expect(() =>
      service.startPlan(scope, {
        id: randomUUID(),
        document_id: doc.id,
        revision: 1,
        brief: "Тема",
        consent: true
      })
    ).toThrow("GENERATION_DISPATCH_DENIED");
  });
});
