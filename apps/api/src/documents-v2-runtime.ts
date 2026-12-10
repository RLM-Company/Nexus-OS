import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { DocumentSourceStore, DocumentPageStore, DocumentJobStore, DocumentTemplateStore, DocumentsV2Store, DocumentLayoutStore } from "@cosmora/db";
import { createDocumentsV2HttpReader } from "./documents-v2-http-reader.js";
import { DocumentsV2Worker } from "./documents-v2-worker.js";
import type { DocumentsV2RouteDependencies } from "./documents-v2-routes.js";

export function configuredDocumentsV2(sql: DatabaseSync, env: NodeJS.ProcessEnv = process.env) {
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
          createDocumentsV2HttpReader(sources, pages, {
            url,
            image,
            token: readFileSync(tokenFile, "utf8").trim()
          }, layouts)
        )
      : undefined;
  const routes: DocumentsV2RouteDependencies = { sources, pages, layouts, templates: new DocumentTemplateStore(sql), documents: new DocumentsV2Store(sql), ...(worker ? { worker } : {}) };
  let timer: ReturnType<typeof setInterval> | undefined;
  const active = new Set<Promise<void>>();
  let stopped = false;
  return {
    routes,
    worker,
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
      await worker?.stop();
      await Promise.all(active);
    }
  };
}
