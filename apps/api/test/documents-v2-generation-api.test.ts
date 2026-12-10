import { randomUUID } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import type { DocumentsV2 } from "@cosmora/contracts";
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
          selection?: {block_id:string};
          target?: { block_id: string };
        };
        return Promise.resolve(
          JSON.stringify(
            input.selection ? {replacement:"Новый текст"} : input.targets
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
  it("recovers a revision-bound autosave without advancing the document", async()=>{
    const created=await app.inject({method:"POST",url:base+"/documents",payload:{
      template_id:"academic-essay",template_revision:1,title:"Initial",formatting_locked:true
    }});
    expect(created.statusCode).toBe(201);
    const doc=created.json<DocumentsV2>(), path=base+"/documents/"+doc.id;
    const candidate={...doc,title:"Recovered"};
    const write=()=>app.inject({method:"PUT",url:path+"/draft",payload:{document:candidate,expected_token:null}});
    const first=await write();
    expect(first.statusCode,first.body).toBe(200);
    const saved=first.json<{token:string;document:DocumentsV2}>();
    expect((await write()).statusCode).toBe(409);
    expect((await app.inject({method:"GET",url:path+"/draft"})).json()).toMatchObject({draft:saved});
    expect((await app.inject({method:"GET",url:path})).json<DocumentsV2>().revision).toBe(1);
    const result=await app.inject({method:"PUT",url:path,payload:candidate,headers:{"x-kosmora-draft-token":saved.token}});
    expect(result.statusCode,result.body).toBe(200);
    expect(result.json<DocumentsV2>().revision).toBe(2);
    expect((await app.inject({method:"GET",url:path+"/draft"})).json()).toEqual({draft:null});
  });
  it("generates a selection proposal without mutating a saved revision",async()=>{
    const created=await app.inject({method:"POST",url:base+"/documents",payload:{
      template_id:"academic-essay",template_revision:1,title:"Initial",formatting_locked:true
    }});
    expect(created.statusCode).toBe(201);
    const doc=created.json<DocumentsV2>(),path=base+"/documents/"+doc.id;
    const block=doc.blocks.find(item=>item.kind==="heading")!;
    const id=randomUUID(), payload={id,revision:doc.revision,brief:"Уточни",consent:true,block_id:block.id,start_utf16:0,end_utf16:4};
    const result=await app.inject({method:"POST",url:path+"/generation/selection",payload});
    expect(result.statusCode,result.body).toBe(202);
    await expect.poll(async()=> (await app.inject({method:"GET",url:path+"/generation/jobs/"+id})).json<{status:string}>().status).toBe("succeeded");
    expect((await app.inject({method:"GET",url:path+"/generation/jobs/"+id})).json()).toMatchObject({kind:"selection",result:{replacement:"Новый текст",start_utf16:0,end_utf16:4}});
    expect((await app.inject({method:"GET",url:path})).json()).toEqual(doc);
    expect((await app.inject({method:"POST",url:path+"/generation/apply",payload:{revision:1,job_ids:[id],replace_existing:true,approved:true}})).statusCode).toBe(409);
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
