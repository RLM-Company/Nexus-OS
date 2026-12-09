import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyRequest } from "fastify";
import { expect, it, vi } from "vitest";
import type { IdentityContext } from "@cosmora/contracts";
import {
  GeneralChatStore,
  openDatabase,
  PresentationManifestStore,
  PresentationReferenceStore,
  PresentationRenderStore,
  PresentationStore,
  proposePresentationDesign,
  runMigrations
} from "@cosmora/db";
import { OpenAIMediaAdapter } from "@cosmora/model-gateway";
import { MediaService } from "../src/media/media-service.js";
import { registerPresentationReferenceRoutes } from "../src/presentation-reference-routes.js";
import { registerPresentationPlanRoutes } from "../src/presentation-plan-routes.js";
import { registerPresentationRenderRoutes } from "../src/presentation-render-routes.js";

const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z",
  "base64"
);
it("connects plan, metered image candidates, critic, reviewed selection and export without live provider calls", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  const directory = mkdtempSync(join(tmpdir(), "presentation-pipeline-"));
  let dispatches = 0;
  const media = new MediaService({
    directory,
    paidEnabled: true,
    adapter: new OpenAIMediaAdapter("unit-fixture", () => {
      dispatches++;
      return Promise.resolve(Response.json({ data: [{ b64_json: jpeg.toString("base64") }] }));
    }),
    ownerBudget: {
      reserve: () => Promise.resolve(),
      reconcile: () => Promise.resolve(),
      uncertain: () => Promise.resolve()
    }
  });
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const manifests = new PresentationManifestStore(db.sqlite);
    const refs = new PresentationReferenceStore(db.sqlite);
    const renders = new PresentationRenderStore(db.sqlite);
    const chats = new GeneralChatStore(db.sqlite);
    const created = decks.create("alice", "Astronomy");
    const deck = decks.save("alice", created.id, created.version, {
      ...created,
      slides: [
        ...created.slides,
        { id: "s2", layout: "content", title: "Stars", body: "", aside: "", notes: "" }
      ]
    });
    const plan = deck.slides.map((slide, i) => ({
      slide_id: slide.id,
      title: slide.title,
      body: `Text ${i + 1}`,
      notes: `Notes ${i + 1}`,
      direction: "Clear layout"
    }));
    manifests.save("alice", deck.id, 0, deck.version, {
      source_mode: "generate",
      source_text: "",
      preserve_text: true,
      reference_mode: "automatic",
      design: "",
      design_passport: proposePresentationDesign(),
      aspect_ratio: "16:9",
      quality: "standard",
      numbering: false,
      plan,
      slides: plan.map((slide) => ({
        slide_id: slide.slide_id,
        direction: slide.direction,
        render_id: null
      }))
    });
    const identityFor = (request: FastifyRequest) =>
      ({
        owner_id: request.headers["x-fixture-owner"] === "bob" ? "bob" : "alice"
      }) as IdentityContext;
    registerPresentationReferenceRoutes(app, decks, manifests, refs, identityFor, media);
    registerPresentationPlanRoutes({ app, decks, manifests, chats, identityFor });
    registerPresentationRenderRoutes({
      app,
      decks,
      manifests,
      refs,
      renders,
      media,
      chats,
      identityFor
    });
    const root = `/api/v1/presentations/${deck.id}`;
    const board = `${root}/renders`;
    const first = `${board}/${plan[0]!.slide_id}`;
    const second = `${board}/${plan[1]!.slide_id}`;
    const request = (url: string, payload: Record<string, unknown>, owner = "alice") =>
      app.inject({
        method: "POST",
        url,
        payload,
        headers: { "x-fixture-owner": owner, "x-kosmora-media-consent": "explicit" }
      });
    const initial = (await app.inject(board)).json<{ content_key: string }>();
    expect((await app.inject(`${root}/image-export`)).statusCode).toBe(409);
    const generation = {
      version: 1,
      deck_version: deck.version,
      attempt: randomUUID(),
      consent: true,
      native_ratio_acknowledged: true,
      design_excerpt_acknowledged: true
    };
    expect((await request(`${first}/generate`, generation, "bob")).statusCode).toBe(404);
    const accepted = await request(`${first}/generate`, generation);
    expect(accepted.statusCode, accepted.body).toBe(202);
    const jobId = accepted.json<{ job_id: string }>().job_id;
    expect((await request(`${first}/generate`, generation)).json()).toMatchObject({
      job_id: jobId
    });
    await vi.waitFor(() => expect(media.get(jobId, "alice")?.status).toBe("done"), {
      timeout: 5000
    });
    expect(dispatches).toBe(1);
    const source = {
      source_id: jobId,
      sha256: media.get(jobId, "alice")!.asset!.sha256!,
      reviewed: true
    };
    expect((await request(`${root}/references/from-studio`, source, "bob")).statusCode).toBe(404);
    expect(
      (await request(`${root}/references/from-studio`, { ...source, sha256: "0".repeat(64) }))
        .statusCode
    ).toBe(409);
    expect((await request(`${root}/references/from-studio`, source)).statusCode).toBe(201);
    expect(dispatches).toBe(1);
    const selection = {
      version: 1,
      deck_version: deck.version,
      attempt: generation.attempt,
      job_id: jobId
    };
    expect((await request(`${first}/accept`, { ...selection, reviewed: true })).statusCode).toBe(
      400
    );
    const criticInput = { ...selection, critic_attempt: randomUUID() };
    const critique = await request(`${first}/critic`, { ...criticInput, consent: true });
    expect(critique.statusCode, critique.body).toBe(201);
    const runId = critique.json<{ run_id: string }>().run_id;
    const message = chats.startAssistantMessage(runId, "alice");
    chats.reserveModelUsage(
      runId,
      {
        attempt: 0,
        registry_version: "fixture-v1",
        provider_id: "fixture",
        model_id: "vision",
        estimated_input_tokens: 100,
        max_output_tokens: 200,
        estimated_cost: null
      },
      "alice"
    );
    chats.appendAssistantDelta(
      message!.id,
      JSON.stringify({ verdict: "PASS", text_fidelity: "match", issues: [], correction: "" })
    );
    chats.completeRun(
      runId,
      "fixture",
      "vision",
      { inputTokens: 10, outputTokens: 20 },
      { attempt: 0, calculatedCost: null }
    );
    expect((await request(`${first}/critic/status`, criticInput)).json()).toMatchObject({
      status: "succeeded",
      report: { verdict: "PASS" }
    });
    const approved = await request(`${first}/accept`, { ...criticInput, reviewed: true });
    expect(approved.statusCode, approved.body).toBe(200);
    const selected = approved.json<{ render: { id: string }; version: number }>();
    expect(selected.version).toBe(2);
    expect((await app.inject(board)).json()).toMatchObject({ content_key: initial.content_key });
    expect((await app.inject(`${board}/${selected.render.id}/image`)).rawPayload).toEqual(jpeg);
    expect(
      (
        await app.inject({
          url: `${board}/${selected.render.id}/image`,
          headers: { "x-fixture-owner": "bob" }
        })
      ).statusCode
    ).toBe(404);
    const next = { ...generation, version: 2, attempt: randomUUID() };
    const other = await request(`${second}/generate`, next);
    expect(other.statusCode, other.body).toBe(202);
    const nextJob = other.json<{ job_id: string }>().job_id;
    await vi.waitFor(() => expect(media.get(nextJob, "alice")?.status).toBe("done"), {
      timeout: 5000
    });
    expect(dispatches).toBe(2);
    const nextSelection = {
      version: 2,
      deck_version: deck.version,
      attempt: next.attempt,
      job_id: nextJob,
      reviewed: true,
      manual_reason: "Inspected fixture"
    };
    expect((await request(`${second}/accept`, nextSelection)).statusCode).toBe(200);
    const exported = await app.inject(`${root}/image-export`);
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.json()).toMatchObject({
      version: 3,
      size_bytes: jpeg.length * 2,
      slides: [
        { notes: "Notes 1", review: { kind: "model" } },
        { notes: "Notes 2", review: { kind: "manual" } }
      ]
    });
    const edited = await app.inject({
      method: "PUT",
      url: `${root}/plan`,
      payload: {
        version: 3,
        deck_version: deck.version,
        plan: plan.map((slide, i) => (i ? slide : { ...slide, direction: "New layout" }))
      }
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const after = manifests.get("alice", deck.id)!;
    expect(after.manifest.slides[0]?.render_id).toBeNull();
    expect(after.manifest.slides[1]?.render_id).not.toBeNull();
    expect((await app.inject(`${root}/image-export`)).statusCode).toBe(409);
    expect((await app.inject(board)).json<{ content_key: string }>().content_key).not.toBe(
      initial.content_key
    );
  } finally {
    media.stop();
    await app.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
