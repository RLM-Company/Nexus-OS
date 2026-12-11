import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  DocumentSourceStore,
  DocumentPageStore,
  DocumentJobStore,
  DocumentTemplateStore,
  DocumentsV2Store,
  DocumentLayoutStore,
  DocumentGenerationStore,
  DocumentImageStore,
  type DocumentSourceScope
} from "@cosmora/db";
import { createDocumentsV2HttpReader } from "./documents-v2-http-reader.js";
import { DocumentsV2Worker } from "./documents-v2-worker.js";
import { DocumentsV2GenerationService } from "./documents-v2-generation-service.js";
import type { DocumentGenerationTransport } from "./documents-v2-generation-transport.js";
import type { DocumentSemanticRanker } from "./documents-v2-semantic.js";
import type { DocumentsV2RouteDependencies } from "./documents-v2-routes.js";

export function configuredDocumentsV2(
  sql: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
  model?: {
    transport: DocumentGenerationTransport;
    allowed: (scope: DocumentSourceScope) => boolean;
    semanticRanker?: DocumentSemanticRanker;
  }
) {
  if (env.KOSMORA_DOCUMENTS_V2_ENABLED !== "true") return undefined;
  const sources = new DocumentSourceStore(sql);
  const pages = new DocumentPageStore(sql);
  const layouts = new DocumentLayoutStore(sql);
  const url = env.DOCUMENT_READER_URL;
  const tokenFile = env.DOCUMENT_READER_TOKEN_FILE;
  const image = env.DOCUMENT_READER_IMAGE;
  const supplied = [url, tokenFile, image].filter(Boolean).length;
  if (supplied !== 0 && supplied !== 3) throw Error("DOCUMENT_READER_CONFIGURATION_INCOMPLETE");
  const worker =
    url && tokenFile && image
      ? new DocumentsV2Worker(
          new DocumentJobStore(sql),
          pages,
          createDocumentsV2HttpReader(
            sources,
            pages,
            {
              url,
              image,
              token: readFileSync(tokenFile, "utf8").trim()
            },
            layouts
          )
        )
      : undefined;
  const documents = new DocumentsV2Store(sql);
  const generation =
    env.KOSMORA_DOCUMENTS_V2_GENERATION_ENABLED === "true" && model
      ? new DocumentsV2GenerationService(
          documents,
          new DocumentGenerationStore(sql, documents),
          model.transport,
          model.allowed,
          model.semanticRanker
        )
      : undefined;
  const routes: DocumentsV2RouteDependencies = {
    sources,
    pages,
    layouts,
    templates: new DocumentTemplateStore(sql),
    documents,
    images: new DocumentImageStore(sql, documents),
    ...(worker ? { worker } : {}),
    ...(generation ? { generation } : {})
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const active = new Set<Promise<void>>();
  let stopped = false;
  return {
    routes,
    worker,
    generation,
    start(onError: () => void) {
      if (!worker || timer || stopped) return;
      const tick = () => {
        if (stopped) return;
        for (let count = active.size; count < 2; count++) {
          const task: Promise<void> = Promise.resolve()
            .then(() => worker.runNext())
            .then(() => undefined)
            .catch(() => {
              stopped = true;
              if (timer) clearInterval(timer);
              onError();
            })
            .finally(() => {
              active.delete(task);
            });
          active.add(task);
        }
      };
      timer = setInterval(tick, 1000);
      timer.unref();
      tick();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await generation?.stop();
      await worker?.stop();
      await Promise.all(active);
    }
  };
}
