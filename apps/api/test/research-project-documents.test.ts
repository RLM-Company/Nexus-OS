import { randomUUID, createHash } from "node:crypto";
import Fastify from "fastify";
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { chunkLibraryPages, type ResearchRun, type ResearchDocumentEvidence } from "@cosmora/core";
import {
  openDatabase,
  runMigrations,
  DocumentLibraryStore,
  PolicyStore,
  ProjectStore,
  ProjectSourceStore,
  CanvasArtifactStore
} from "@cosmora/db";
import { registerResearchRoutes } from "../src/research/research-routes.js";
import { ResearchStore } from "../src/research/research-store.js";
import { ResearchDocuments } from "../src/research/research-documents.js";
import { ResearchPageReader } from "../src/research/page-reader.js";
import { registerDocumentLibraryRoutes } from "../src/document-library-routes.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { ArtifactContext } from "../src/artifact-context.js";

const project = "project-a",
  owner = "owner-a";
const root = "/api/v1/research",
  libraryPath = "/api/v1/projects/" + project + "/document-library";
const question = "Сколько стоит месячный тариф Orion для команды?";
const line = (price: number) => "Месячный тариф Orion для команды стоит " + price + " рублей.";
const web = "https://example.org/offer";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function setup() {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const app = Fastify();
  const projects = new ProjectStore(db.sqlite),
    policy = new PolicyStore(db.sqlite),
    library = new DocumentLibraryStore(db.sqlite),
    sources = new ProjectSourceStore(db.sqlite),
    store = new ResearchStore(db.sqlite);
  for (const id of [project, "project-b"]) {
    projects.createEmptyProject(id, "Проверка", owner, "ACTIVE");
    policy.updateProfile({
      projectId: id,
      baseLevel: "A1",
      expectedVersion: policy.ensureProfile(id)!.version,
      overrides: []
    });
  }
  function file(name: string, text: string, projectId = project) {
    const row = library.stage(projectId, owner, name, Buffer.from(text));
    const pages = [{ page: name.endsWith(".pdf") ? 1 : null, text }];
    return library.complete(projectId, owner, row.id, pages, chunkLibraryPages(pages)).id;
  }
  const a = file("прайс.txt", line(240) + "\nPRIVATE-A <script>alert('unsafe')</script>");
  const b = file("бюджет.txt", line(270) + "\nPRIVATE-B");
  const unrelated = file("другое.txt", "Морская навигация");
  const foreign = file("конфиденциально.txt", line(600) + "\nFOREIGN", "project-b");
  const pending = library.stage(project, owner, "pending.txt", Buffer.from("processing")).id;
  const denied = (p: string, o: string) => sources.excludedDocumentFileIds(p, o);
  const queries: string[] = [];
  let current = owner;
  const identityFor = () => ({
    ...LOCAL_DEVELOPMENT_IDENTITY,
    owner_id: current,
    actor_id: current
  });
  registerDocumentLibraryRoutes(app, library, identityFor, denied);
  const coordinator = registerResearchRoutes({
    app,
    store,
    projects,
    policy,
    identityFor,
    documents: new ResearchDocuments(library, denied),
    excludedSourceIds: (run) =>
      new Set(
        sources
          .exclusions(run.project_id, run.owner_id)
          .items.filter((item) => item.source_kind === "research_page")
          .map((item) => item.source_id)
      ),
    search: {
      configured: true,
      search: (query) => {
        queries.push(query);
        return Promise.resolve({
          query,
          searched_at: new Date().toISOString(),
          items: [{ url: web, title: "Предложение", snippet: "" }]
        });
      }
    },
    reader: new ResearchPageReader({
      resolver: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
      transport: (url) =>
        Promise.resolve(
          url.pathname === "/robots.txt"
            ? { status: 404, body: "", contentType: "" }
            : { status: 200, body: line(300), contentType: "text/plain" }
        )
    })
  });
  function exclude(id: string, kind: "research_page" | "document_file" = "document_file") {
    sources.updateExclusions(project, owner, {
      expected_version: sources.exclusions(project, owner).version,
      exclusions: [
        {
          source_id: id,
          source_kind: kind,
          reason: "fixture",
          excluded_at: new Date().toISOString()
        }
      ]
    });
  }
  const start = (ids: string[], changes: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: root,
      payload: {
        project_id: project,
        question,
        search_mode: "deep_research",
        synthesize: false,
        scope: { max_queries: 1 },
        project_document_ids: ids,
        client_request_id: randomUUID(),
        ...changes
      }
    });
  async function ready(ids: string[], changes: Record<string, unknown> = {}) {
    const response = await start(ids, changes);
    expect(response.statusCode, response.body).toBe(201);
    const id = response.json<ResearchRun>().id;
    await expect.poll(() => store.get(id, owner)?.status).toBe("completed");
    return root + "/" + id;
  }
  return {
    a,
    b,
    unrelated,
    pending,
    foreign,
    db,
    store,
    start,
    ready,
    queries,
    app,
    library,
    exclude,
    as: (o: string) => {
      current = o;
    },
    close: async () => {
      await coordinator.stop();
      await app.close();
      db.close();
    }
  };
}

describe("Deep Research project evidence", () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    f = await setup();
  });
  afterEach(async () => {
    await f.close();
  });
  it("pairs two pinned documents with web evidence, without copying private text into history, external queries or chat", async () => {
    const request = { client_request_id: randomUUID() };
    const path = await f.ready([f.a, f.b], request);
    const response = await f.app.inject({ url: path + "/project-evidence" });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    const result = response.json<ResearchDocumentEvidence>();
    expect(result.documents[0]?.excerpts[0]).toMatchObject({
      ref: "D1:E1",
      finding: line(240),
      citation: "прайс.txt, строки 1–2"
    });
    expect(result.documents[1]?.excerpts[0]?.quote).toContain("PRIVATE-B");
    expect(result.differences.map((d) => [d.left, d.right])).toEqual(
      expect.arrayContaining([
        ["D1:E1", "D2:E1"],
        ["D1:E1", "S1:E1"]
      ])
    );
    const md = await f.app.inject({ url: path + "/export/md" });
    const html = await f.app.inject({ url: path + "/export/html" });
    expect(md.body).toContain("[D1:E1](#excerpt-D1-E1)");
    expect(md.body).toContain("Возможное расхождение");
    expect(html.body).toContain('href="#excerpt-D2-E1"');
    expect(html.body).toContain('id="excerpt-D2-E1"');
    expect(html.body).toContain("&lt;script&gt;");
    expect(html.body).not.toContain("<script>");
    expect(md.body).not.toContain("FOREIGN");
    expect((await f.app.inject({ url: root })).body).not.toContain("PRIVATE");
    expect((await f.start([f.a, f.b], request)).statusCode).toBe(200);
    expect((await f.start([f.b], request)).statusCode).toBe(409);
    expect(f.queries).toEqual([question]);
    const artifacts = new ArtifactContext(new CanvasArtifactStore(f.db.sqlite), undefined, f.store);
    expect(artifacts.list(project, owner)?.some((item) => item.kind === "research")).toBe(false);
    expect(f.library.original(project, owner, f.b)?.bytes.toString()).toContain("PRIVATE-B");
  });
  it("denies missing, foreign, unfinished, duplicate, excessive and excluded selections before search", async () => {
    f.exclude(f.a);
    const url = root + "/projects/" + project + "/documents";
    const menu = await f.app.inject({ url });
    expect(
      menu
        .json<{ items: { id: string }[] }>()
        .items.map((i) => i.id)
        .sort()
    ).toEqual([f.b, f.unrelated].sort());
    for (const ids of [[f.foreign], [f.pending], [f.a, f.b], ["missing"]])
      expect((await f.start(ids)).statusCode).toBe(409);
    for (const ids of [
      [f.b, f.b],
      [f.a, f.b, f.unrelated]
    ])
      expect((await f.start(ids)).statusCode).toBe(400);
    expect((await f.start([f.b], { search_mode: "search", scope: undefined })).statusCode).toBe(
      400
    );
    f.as("owner-b");
    expect((await f.app.inject({ url })).statusCode).toBe(404);
    expect((await f.start([f.b])).statusCode).toBe(404);
    expect(f.queries).toEqual([]);
    expect(f.store.list(owner)).toEqual([]);
  });
  it("rechecks revocation on evidence, library search, replay, continuation and both export formats", async () => {
    const request = { client_request_id: randomUUID() };
    const path = await f.ready([f.a, f.b], request);
    f.as("owner-b");
    for (const route of [
      path,
      path + "/project-evidence",
      path + "/export/md",
      path + "/export/html"
    ])
      expect((await f.app.inject({ url: route })).statusCode).toBe(404);
    f.as(owner);
    f.exclude(f.a);
    for (const url of [
      path + "/project-evidence",
      path + "/export/md",
      path + "/export/html",
      path + "/artifacts"
    ]) {
      const response = await f.app.inject({ url });
      expect(response.statusCode).toBe(409);
      expect(response.body).not.toContain("PRIVATE");
    }
    for (const file_ids of [[], [f.a], [f.a, f.b]]) {
      const result = await f.app.inject({
        method: "POST",
        url: libraryPath + "/search",
        payload: { file_ids, question }
      });
      expect(result.statusCode).toBe(200);
      expect(result.body).not.toContain("PRIVATE-A");
      if (file_ids.length !== 1) expect(result.body).toContain("PRIVATE-B");
    }
    expect((await f.start([f.a, f.b], request)).statusCode).toBe(409);
    expect((await f.start([f.a])).statusCode).toBe(409);
    const path2 = await f.ready([f.b], {
      parent_run_id: path.split("/").at(-1),
      question: "Какова стоимость тарифа Orion для команды?",
      reuse_parent_evidence: true
    });
    const copy = await f.app.inject({ url: path2 + "/export/html" });
    expect(copy.body).toContain("PRIVATE-B");
    expect(copy.body).not.toContain("PRIVATE-A");
  });
  it("detects content drift even at the same timestamp and blocks deleted files", async () => {
    const path = await f.ready([f.a, f.b]);
    f.db.sqlite
      .prepare("UPDATE document_library_chunks SET content=? WHERE file_id=?")
      .run("tampered", f.a);
    expect((await f.app.inject({ url: path + "/project-evidence" })).statusCode).toBe(409);
    expect((await f.app.inject({ url: path + "/export/md" })).statusCode).toBe(409);
    const second = await f.ready([f.b]);
    f.library.remove(project, owner, f.b);
    expect((await f.app.inject({ url: second + "/export/html" })).statusCode).toBe(409);
  });
  it("prevents a saved web report from being reattached after exclusion, even using its old hash", async () => {
    const path = await f.ready([], { project_document_ids: undefined });
    const artifacts = new ArtifactContext(new CanvasArtifactStore(f.db.sqlite), undefined, f.store);
    const candidate = artifacts.list(project, owner)!.find((item) => item.kind === "research")!;
    expect(path).toBe(root + "/" + candidate.id);
    const preview = () =>
      artifacts.preview(project, owner, { source: candidate, selection: { kind: "full" } });
    expect(JSON.stringify(preview())).toContain("300 рублей");
    f.exclude(digest(web), "research_page");
    expect(artifacts.list(project, owner)?.some((item) => item.id === candidate.id)).toBe(false);
    expect(preview).toThrow("ARTIFACT_CONTEXT_NOT_FOUND");
  });
  it("reports gaps without inventing evidence and redacts excluded pages in owner exports", async () => {
    const path = await f.ready([f.unrelated]);
    const result = await f.app.inject({ url: path + "/export/md" });
    expect(result.body).toContain("совпадений по запросу нет");
    expect(result.body).not.toContain("Морская навигация");
    f.exclude(digest(web), "research_page");
    f.store.fence(owner);
    expect(JSON.stringify(f.store.privacyList(owner))).not.toContain(line(300));
  });
});
