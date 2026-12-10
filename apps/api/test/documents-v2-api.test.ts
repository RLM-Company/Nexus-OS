import { createHash, randomUUID } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import {
  DocumentPageStore,
  DocumentSourceStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
describe("documents v2 opt-in source API", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof buildApp>;
  let base: string;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    base =
      "/api/v1/projects/" +
      projects.createProject("Documents", "documents-v2-api-project").project.id +
      "/documents-v2/sources";
    app = buildApp({
      config: loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" }),
      database: db,
      projectStore: projects,
      documentsV2: {
        sources: new DocumentSourceStore(db.sqlite),
        pages: new DocumentPageStore(db.sqlite)
      }
    });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });
  const start = (id: string, name: string, data: Buffer) =>
    app.inject({
      method: "POST",
      url: base,
      payload: { id, name, bytes: data.length, sha256: hash(data) }
    });
  const chunk = (id: string, data: Buffer, digest = hash(data)) =>
    app.inject({
      method: "PUT",
      url: base + "/" + id + "/chunks/0",
      headers: {
        "content-type": "application/vnd.kosmora.document-chunk",
        "x-kosmora-chunk-sha256": digest
      },
      payload: data
    });
  it("retries upload, verifies original and extracts text without model execution", async () => {
    const id = randomUUID();
    const text = "Привет\r\nСумма 123";
    const data = Buffer.from(text);
    expect((await start(id, "source.txt", data)).statusCode).toBe(201);
    expect((await chunk(id, data, "0".repeat(64))).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: base + "/" + id + "/seal" })).statusCode).toBe(
      409
    );
    expect((await chunk(id, data)).statusCode).toBe(200);
    expect((await chunk(id, data)).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: base + "/" + id + "/seal" })).statusCode).toBe(
      200
    );
    const download = await app.inject({ method: "GET", url: base + "/" + id + "/download" });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload).toEqual(data);
    expect(
      (await app.inject({ method: "POST", url: base + "/" + id + "/extract" })).statusCode
    ).toBe(200);
    const result = await app.inject({ method: "GET", url: base + "/" + id + "/pages/1" });
    expect(result.statusCode).toBe(200);
    expect(result.json<{ fragments: { text: string }[] }>().fragments[0]?.text).toBe(text);
    expect((await app.inject({ method: "GET", url: base })).json()).toMatchObject({
      sources: [{ id, sealed: 1 }]
    });
    const found = await app.inject({
      method: "POST",
      url: base + "/" + id + "/search",
      payload: { query: "Сумма", cursor: { page: 1, fragment: 0, offset: 0 }, page_limit: 10 }
    });
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json()).toMatchObject({
      hits: [{ anchor: { source_id: id, quote: "Сумма", page: 1 }, extraction: "text" }],
      next: null,
      examined: { text: 1 }
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/v1/projects/unknown/documents-v2/sources" }))
        .statusCode
    ).toBe(404);
  });
  it("denies unknown projects, unsealed downloads, and PDF execution on the API host", async () => {
    const id = randomUUID();
    const data = Buffer.from("%PDF-synthetic");
    expect((await start(id, "source.pdf", data)).statusCode).toBe(201);
    expect(
      (await app.inject({ method: "GET", url: base + "/" + id + "/download" })).statusCode
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/v1/projects/unknown/documents-v2/sources/" + id
        })
      ).statusCode
    ).toBe(404);
    expect((await chunk(id, data)).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: base + "/" + id + "/seal" })).statusCode).toBe(
      200
    );
    expect(
      (await app.inject({ method: "POST", url: base + "/" + id + "/extract" })).statusCode
    ).toBe(503);
    expect(
      (await app.inject({ method: "DELETE", url: base + "/" + id + "/upload" })).statusCode
    ).toBe(409);
  });
});
