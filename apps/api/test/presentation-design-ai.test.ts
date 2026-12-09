import {
  GeneralChatStore,
  openDatabase,
  PresentationManifestStore,
  PresentationStore,
  proposePresentationDesign,
  runMigrations
} from "@cosmora/db";
import type { IdentityContext } from "@cosmora/contracts";
import Fastify from "fastify";
import { expect, it } from "vitest";
import {
  parseDesignProposal,
  registerPresentationDesignAiRoutes
} from "../src/presentation-design-ai-routes.js";

it("parses a bounded structured proposal, not arbitrary model actions", () => {
  const passport = proposePresentationDesign();
  expect(parseDesignProposal(JSON.stringify(passport))).toEqual(passport);
  expect(() => parseDesignProposal(JSON.stringify({ ...passport, execute: true }))).toThrow();
  expect(() => parseDesignProposal("x".repeat(16001))).toThrow();
});

it("requires consent, scopes the draft to its owner and reuses the same model-run receipt", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const manifests = new PresentationManifestStore(db.sqlite);
    const chats = new GeneralChatStore(db.sqlite);
    const deck = decks.create("alice", "Astronomy");
    registerPresentationDesignAiRoutes({
      app,
      decks,
      manifests,
      chats,
      identityFor: (request) =>
        ({
          owner_id: request.headers["x-fixture-owner"] === "bob" ? "bob" : "alice"
        }) as IdentityContext
    });
    const url = `/api/v1/presentations/${deck.id}/design/proposal`;
    const input = {
      version: 0,
      deck_version: 1,
      attempt: "11111111-1111-4111-8111-111111111111",
      brief: "Dark editorial design"
    };
    expect((await app.inject({ method: "POST", url, payload: input })).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: { ...input, consent: true },
          headers: { "x-fixture-owner": "bob" }
        })
      ).statusCode
    ).toBe(404);
    const accepted = await app.inject({
      method: "POST",
      url,
      payload: { ...input, consent: true }
    });
    expect(accepted.statusCode).toBe(201);
    const runId = accepted.json<{ run_id: string }>().run_id;
    const repeated = await app.inject({
      method: "POST",
      url,
      payload: { ...input, consent: true }
    });
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toMatchObject({ run_id: runId });
    expect(
      (await app.inject({ method: "POST", url: `${url}/status`, payload: input })).json()
    ).toMatchObject({ status: "queued", run_id: runId });
    const assistant = chats.startAssistantMessage(runId, "alice");
    expect(assistant).not.toBeNull();
    chats.appendAssistantDelta(assistant!.id, JSON.stringify(proposePresentationDesign()));
    chats.completeRun(
      runId,
      "fixture",
      "fixture-model",
      { inputTokens: 10, outputTokens: 20 },
      { attempt: 0, calculatedCost: null }
    );
    expect(
      (await app.inject({ method: "POST", url: `${url}/status`, payload: input })).json()
    ).toMatchObject({
      status: "succeeded",
      provider: "fixture",
      model: "fixture-model",
      passport: proposePresentationDesign()
    });
    expect(manifests.get("alice", deck.id)).toBeNull();
    decks.save("alice", deck.id, 1, { ...deck, title: "Changed" });
    expect(
      (await app.inject({ method: "POST", url: `${url}/status`, payload: input })).statusCode
    ).toBe(409);
  } finally {
    await app.close();
    db.close();
  }
});
