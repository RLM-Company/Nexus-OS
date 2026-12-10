import { createHash, randomUUID } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import type { DocumentsV2, DocumentsV2Anchor } from "@cosmora/contracts";
import {
  DocumentGenerationStore,
  DocumentsV2Store,
  DocumentTemplateStore,
  DocumentPageStore,
  DocumentSourceStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { DocumentsV2GenerationService } from "../src/documents-v2-generation-service.js";

describe("Documents V2 generation API", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof buildApp>;
  let service: DocumentsV2GenerationService;
  let base: string;
  let allowed: boolean;
  let calls: number;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const project = projects.createProject("Documents", "documents-v2-generation-api").project;
    base = "/api/v1/projects/" + project.id + "/documents-v2";
    const documents = new DocumentsV2Store(db.sqlite);
    allowed = true;
    calls = 0;
    service = new DocumentsV2GenerationService(
      documents,
      new DocumentGenerationStore(db.sqlite, documents),
      ({ prompt }) => {
        calls++;
        const input = JSON.parse(prompt.input) as {
          targets?: { block_id: string; heading: string }[];
          selection?: { block_id: string };
          mode?: string;
          evidence?: { key: string; text: string }[];
          target?: { block_id: string };
        };
        return Promise.resolve(
          JSON.stringify(
            input.mode === "search"
              ? {
                  summary: "Ответ по источнику",
                  limitations: ["Лексический отбор"],
                  findings: [
                    {
                      category: "fact",
                      severity: "low",
                      block_id: null,
                      message: "Найден факт",
                      suggestion: "Проверить оригинал",
                      evidence: [{ key: input.evidence?.[0]?.key, quote: "факт" }]
                    }
                  ]
                }
              : input.mode
                ? {
                    summary: "Проверка",
                    limitations: ["Только переданные блоки"],
                    findings: [
                      {
                        category: "structure",
                        severity: "low",
                        block_id: "body",
                        message: "Уточнить структуру",
                        suggestion: "Добавить тезис",
                        evidence: []
                      }
                    ]
                  }
                : input.selection
                  ? { replacement: "Новый текст" }
                  : input.targets
                    ? input.targets.map((target) => ({
                        block_id: target.block_id,
                        heading: target.heading,
                        instruction: "Черновик"
                      }))
                    : { block_id: input.target?.block_id, paragraphs: ["Сгенерированный черновик"] }
          )
        );
      },
      () => allowed
    );
    app = buildApp({
      config: loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" }),
      database: db,
      projectStore: projects,
      documentsV2: {
        sources: new DocumentSourceStore(db.sqlite),
        pages: new DocumentPageStore(db.sqlite),
        templates: new DocumentTemplateStore(db.sqlite),
        documents,
        generation: service
      }
    });
  });
  afterEach(async () => {
    await service.stop();
    await app.close();
    db.close();
  });
  it("retrieves a large logical page and sends only bounded ranked snippets", async () => {
    const source = randomUUID(),
      bytes = Buffer.from("Нейтральное описание. ".repeat(6000) + " Источник содержит факт.");
    const hash = createHash("sha256").update(bytes).digest("hex"),
      sourcePath = base + "/sources/" + source;
    expect(
      (
        await app.inject({
          method: "POST",
          url: base + "/sources",
          payload: { id: source, name: "long.txt", bytes: bytes.length, sha256: hash }
        })
      ).statusCode
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: sourcePath + "/chunks/0",
          headers: {
            "content-type": "application/vnd.kosmora.document-chunk",
            "x-kosmora-chunk-sha256": hash
          },
          payload: bytes
        })
      ).statusCode
    ).toBe(200);
    expect((await app.inject({ method: "POST", url: sourcePath + "/seal" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: sourcePath + "/extract" })).statusCode).toBe(
      200
    );
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: { template_id: "blank", template_revision: 1, title: "Retrieval" }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>(),
      path = base + "/documents/" + doc.id;
    const payload = {
      id: randomUUID(),
      revision: doc.revision,
      brief: "факт",
      consent: true,
      mode: "search",
      ranges: [{ source_id: source, first_page: 1, last_page: 1 }],
      block_offset: 0,
      block_count: 0
    };
    const accepted = await app.inject({
      method: "POST",
      url: path + "/generation/review",
      payload
    });
    expect(accepted.statusCode, accepted.body).toBe(202);
    await expect
      .poll(
        async () =>
          (await app.inject({ method: "GET", url: path + "/generation/jobs/" + payload.id })).json<{
            status: string;
          }>().status
      )
      .toBe("succeeded");
    expect(
      (await app.inject({ method: "GET", url: path + "/generation/jobs/" + payload.id })).json()
    ).toMatchObject({
      result: {
        mode: "search",
        retrieval: { method: "ranked_keywords", selected_fragments: 1 },
        findings: [{ evidence: [{ anchor: { source_id: source, quote: "факт" } }] }]
      }
    });
    const none = await app.inject({
      method: "POST",
      url: path + "/generation/review",
      payload: { ...payload, id: randomUUID(), brief: "неизвестно" }
    });
    expect(none.statusCode).toBe(400);
    expect(calls).toBe(1);
  });
  it("reviews a bounded saved document without modifying it or redispatching", async () => {
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: { template_id: "blank", template_revision: 1, title: "Critique" }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>(),
      path = base + "/documents/" + doc.id;
    const payload = {
      id: randomUUID(),
      revision: 1,
      brief: "Проверка",
      consent: true,
      mode: "critique",
      ranges: [],
      block_offset: 0,
      block_count: 1
    };
    const request = () => app.inject({ method: "POST", url: path + "/generation/review", payload });
    const result = await request();
    expect(result.statusCode, result.body).toBe(202);
    await expect
      .poll(
        async () =>
          (await app.inject({ method: "GET", url: path + "/generation/jobs/" + payload.id })).json<{
            status: string;
          }>().status
      )
      .toBe("succeeded");
    expect((await request()).statusCode).toBe(202);
    expect(calls).toBe(1);
    expect(
      (await app.inject({ method: "GET", url: path + "/generation/jobs/" + payload.id })).json()
    ).toMatchObject({
      kind: "review",
      result: { mode: "critique", supplied_blocks: ["body"], findings: [{ category: "structure" }] }
    });
    expect((await app.inject({ method: "GET", url: path })).json()).toEqual(doc);
    expect(
      (
        await app.inject({
          method: "POST",
          url: path + "/generation/review",
          payload: { ...payload, id: randomUUID(), mode: "compare" }
        })
      ).statusCode
    ).toBe(400);
  });
  it("recovers a revision-bound autosave without advancing the document", async () => {
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: {
        template_id: "academic-essay",
        template_revision: 1,
        title: "Initial",
        formatting_locked: true
      }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>(),
      path = base + "/documents/" + doc.id;
    const candidate = { ...doc, title: "Recovered" };
    const write = () =>
      app.inject({
        method: "PUT",
        url: path + "/draft",
        payload: { document: candidate, expected_token: null }
      });
    const first = await write();
    expect(first.statusCode, first.body).toBe(200);
    const saved = first.json<{ token: string; document: DocumentsV2 }>();
    expect((await write()).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: path + "/draft" })).json()).toMatchObject({
      draft: saved
    });
    expect((await app.inject({ method: "GET", url: path })).json<DocumentsV2>().revision).toBe(1);
    const result = await app.inject({
      method: "PUT",
      url: path,
      payload: candidate,
      headers: { "x-kosmora-draft-token": saved.token }
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json<DocumentsV2>().revision).toBe(2);
    expect((await app.inject({ method: "GET", url: path + "/draft" })).json()).toEqual({
      draft: null
    });
  });
  it("generates a selection proposal without mutating a saved revision", async () => {
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: {
        template_id: "academic-essay",
        template_revision: 1,
        title: "Initial",
        formatting_locked: true
      }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>(),
      path = base + "/documents/" + doc.id;
    const block = doc.blocks.find((item) => item.kind === "heading")!;
    const id = randomUUID(),
      payload = {
        id,
        revision: doc.revision,
        brief: "Уточни",
        consent: true,
        block_id: block.id,
        start_utf16: 0,
        end_utf16: 4
      };
    const result = await app.inject({
      method: "POST",
      url: path + "/generation/selection",
      payload
    });
    expect(result.statusCode, result.body).toBe(202);
    await expect
      .poll(
        async () =>
          (await app.inject({ method: "GET", url: path + "/generation/jobs/" + id })).json<{
            status: string;
          }>().status
      )
      .toBe("succeeded");
    expect(
      (await app.inject({ method: "GET", url: path + "/generation/jobs/" + id })).json()
    ).toMatchObject({
      kind: "selection",
      result: { replacement: "Новый текст", start_utf16: 0, end_utf16: 4 }
    });
    expect((await app.inject({ method: "GET", url: path })).json()).toEqual(doc);
    expect(
      (
        await app.inject({
          method: "POST",
          url: path + "/generation/apply",
          payload: { revision: 1, job_ids: [id], replace_existing: true, approved: true }
        })
      ).statusCode
    ).toBe(409);
  });
  it("binds a citation to trusted immutable extraction and protects it from forged evidence", async () => {
    const source = randomUUID(),
      bytes = Buffer.from("Источник содержит факт.");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const path = base + "/sources/" + source;
    expect(
      (
        await app.inject({
          method: "POST",
          url: base + "/sources",
          payload: { id: source, name: "source.txt", bytes: bytes.length, sha256 }
        })
      ).statusCode
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: path + "/chunks/0",
          headers: {
            "content-type": "application/vnd.kosmora.document-chunk",
            "x-kosmora-chunk-sha256": sha256
          },
          payload: bytes
        })
      ).statusCode
    ).toBe(200);
    expect((await app.inject({ method: "POST", url: path + "/seal" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: path + "/extract" })).statusCode).toBe(200);
    const search = await app.inject({
      method: "POST",
      url: path + "/search",
      payload: { query: "факт", cursor: { page: 1, fragment: 0, offset: 0 }, page_limit: 10 }
    });
    expect(search.statusCode, search.body).toBe(200);
    const anchor = search.json<{
      hits: { anchor: DocumentsV2Anchor }[];
    }>().hits[0]!.anchor;
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: { template_id: "blank", template_revision: 1, title: "Evidence" }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>(),
      docPath = base + "/documents/" + doc.id;
    const request = {
      revision: doc.revision,
      block_id: doc.blocks[0]!.id,
      anchor,
      approved: true,
      acknowledge_ocr: false
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: docPath + "/citations",
          payload: { ...request, anchor: { ...anchor, quote: "ложь" } }
        })
      ).statusCode
    ).toBe(409);
    const attached = await app.inject({
      method: "POST",
      url: docPath + "/citations",
      payload: request
    });
    expect(attached.statusCode, attached.body).toBe(200);
    const saved = attached.json<DocumentsV2>();
    expect(saved.revision).toBe(2);
    expect(
      (
        await app.inject({ method: "GET", url: docPath + "/citations/verify?revision=2&offset=0" })
      ).json()
    ).toMatchObject({ checks: [{ verified: true, extraction: "text" }], next: null });
    expect(
      (await app.inject({ method: "PUT", url: docPath, payload: { ...saved, citations: [] } }))
        .statusCode
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: docPath + "/citations/" + saved.citations[0]!.id + "?revision=2&approved=true"
        })
      ).statusCode
    ).toBe(200);
  });
  it("applies approved proposals together, rejects stale revisions, and never redispatches a repeated request", async () => {
    const created = await app.inject({
      method: "POST",
      url: base + "/documents",
      payload: {
        template_id: "academic-essay",
        template_revision: 1,
        title: "Test",
        formatting_locked: true
      }
    });
    expect(created.statusCode).toBe(201);
    const doc = created.json<DocumentsV2>();
    const path = base + "/documents/" + doc.id;
    const generation = path + "/generation";
    const plan = { id: randomUUID(), revision: doc.revision, brief: "Тема", consent: true };
    const planStart = () =>
      app.inject({ method: "POST", url: generation + "/plan", payload: plan });
    expect((await planStart()).statusCode).toBe(202);
    expect((await planStart()).statusCode).toBe(202);
    const status = async (id: string) =>
      (await app.inject({ method: "GET", url: generation + "/jobs/" + id })).json<{
        status: string;
      }>().status;
    await expect.poll(() => status(plan.id)).toBe("succeeded");
    expect(calls).toBe(1);
    const jobs: string[] = [];
    for (const target of doc.blocks.filter((block) => block.kind === "paragraph").slice(0, 2)) {
      const id = randomUUID();
      const section = await app.inject({
        method: "POST",
        url: generation + "/section",
        payload: {
          ...plan,
          id,
          plan_id: plan.id,
          block_id: target.id,
          approved: true
        }
      });
      expect(section.statusCode).toBe(202);
      await expect.poll(() => status(id)).toBe("succeeded");
      jobs.push(id);
    }
    const before = await app.inject({ method: "GET", url: path });
    expect(before.json<DocumentsV2>()).toEqual(doc);
    const apply = (ids: string[]) =>
      app.inject({
        method: "POST",
        url: generation + "/apply",
        payload: {
          revision: doc.revision,
          job_ids: ids,
          replace_existing: false,
          approved: true
        }
      });
    expect((await apply([jobs[0]!, randomUUID()])).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: path })).json<DocumentsV2>()).toEqual(doc);
    const applied = await apply(jobs);
    expect(applied.statusCode).toBe(200);
    expect(applied.json<DocumentsV2>().revision).toBe(2);
    expect(applied.json<DocumentsV2>().default_style).toEqual(doc.default_style);
    expect((await apply(jobs)).statusCode).toBe(409);
    expect(calls).toBe(3);
    allowed = false;
    expect(
      (
        await app.inject({
          method: "POST",
          url: generation + "/plan",
          payload: { ...plan, id: randomUUID(), revision: 2 }
        })
      ).statusCode
    ).toBe(403);
  });
});
