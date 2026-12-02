import Fastify from "fastify";
import { ChatService } from "@cosmora/core";
import { DocumentAnswerStore, DocumentLibraryStore, openDatabase } from "@cosmora/db";
import {
  DocumentAnswerService,
  type DocumentAnswerTransport
} from "../../src/document-answer-service.js";
import { registerDocumentAnswerRoutes } from "../../src/document-answer-routes.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../../src/identity.js";

const path = process.argv[2];
if (!path || !process.send) throw Error("Run only as a child of the checkpoint test.");
const database = openDatabase(path);
const library = new DocumentLibraryStore(database.sqlite);

class CrashCheckpointStore extends DocumentAnswerStore {
  override saveBatch(...args: Parameters<DocumentAnswerStore["saveBatch"]>) {
    const saved = super.saveBatch(...args);
    if (saved && args[1] === 0 && args[5] !== false)
      process.send?.({ saved: args[0].id, chunks: args[4].analyzed_chunks });
    return saved;
  }
}

const store = new CrashCheckpointStore(database.sqlite);
let calls = 0;
const route = {
  attempt: 0,
  registry_version: "fixture",
  provider_id: "fixture",
  model_id: "fixture",
  estimated_input_tokens: 200,
  max_output_tokens: 300,
  estimated_cost: null
};
const transport: DocumentAnswerTransport = {
  assertRoute: () => undefined,
  async *stream(request, signal) {
    if (++calls > 1) {
      // Keep other batches in flight while the first commit becomes durable.
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) reject(new Error("fixture stopped"));
        else
          signal?.addEventListener("abort", () => reject(new Error("fixture stopped")), {
            once: true
          });
      });
      return;
    }
    const hit = /\[(S\d+)\] [^\n]+\n([^\n]+)/u.exec(request.messages[1]!.content)!;
    yield { type: "route.selected", route };
    yield { type: "text.delta", delta: `«${hit[2]!.slice(0, 75)}» [${hit[1]}]` };
    yield {
      type: "response.completed",
      route,
      provider: "fixture",
      model: "fixture",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 5 },
      calculatedCost: null
    };
  }
};
const app = Fastify();
app.addHook("onSend", (request, _reply, _payload, done) => {
  // The actual handler has committed its admission. Hold the response at the HTTP
  // boundary so the parent can kill this process after the first batch commit.
  if (request.method !== "POST") done();
});
registerDocumentAnswerRoutes(
  app,
  new DocumentAnswerService(
    library,
    store,
    transport,
    new ChatService({
      preferredProvider: "fixture",
      preferredModelAlias: "fixture",
      fallbackAllowed: false
    }),
    { reserve: () => true, reconcile: () => undefined, uncertain: () => undefined }
  ),
  () => LOCAL_DEVELOPMENT_IDENTITY
);
const address = await app.listen({ host: "127.0.0.1", port: 0 });
process.send({ address });
