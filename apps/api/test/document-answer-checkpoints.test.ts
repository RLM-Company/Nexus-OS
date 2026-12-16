import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { SupplierWorkEvidence } from "@cosmora/contracts";
import { loadServerConfig } from "@cosmora/config";
import { ChatService } from "@cosmora/core";
import {
  openDatabase,
  runMigrations,
  ProjectStore,
  DocumentLibraryStore,
  GeneralChatStore,
  EmergencyStopStore,
  ManagerWorkStore,
  PolicyStore,
  DocumentAnswerStore
} from "@cosmora/db";
import { buildModelRuntime } from "../src/model-runtime.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { buildApp } from "../src/app.js";
import {
  DocumentAnswerService,
  type DocumentAnswerTransport
} from "../src/document-answer-service.js";

function pdf(texts: string[]) {
  const count = texts.length;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${texts.map((_, i) => `${i * 2 + 4} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  for (const text of texts) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`
    );
    const stream =
      "BT /F1 10 Tf 42 740 Td " +
      text
        .split("\n")
        .map((line) => `(${line}) Tj 0 -14 Td`)
        .join(" ") +
      " ET";
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let data = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(data.length);
    data += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(
    data +
      `xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
      offsets
        .slice(1)
        .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
        .join("") +
      `trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${data.length}\n%%EOF\n`
  );
}

const route = {
  attempt: 0,
  registry_version: "fixture",
  provider_id: "fixture",
  model_id: "fixture",
  estimated_input_tokens: 200,
  max_output_tokens: 300,
  estimated_cost: null
};

let tmp: string;
let dbPath: string;
let child: ReturnType<typeof fork> | undefined;
let crashAddress: string;
let fixtureStartupMs: number;

beforeAll(
  async () => {
    tmp = mkdtempSync(join(tmpdir(), "nexus-answer-batches-"));
    dbPath = join(tmp, "fixture.db");
    const database = openDatabase(dbPath);
    try {
      await runMigrations(database);
    } finally {
      database.close();
    }
    // Start the TypeScript fixture outside the product test's deadline.
    // The HTTP request and the first durable batch still run inside the test.
    const started = Date.now();
    const crashProcess = fork(
      fileURLToPath(new URL("./fixtures/document-answer-crash-server.ts", import.meta.url)),
      [dbPath],
      {
        execArgv: ["--import", "tsx", "--conditions=development"],
        stdio: ["ignore", "inherit", "inherit", "ipc"]
      }
    );
    child = crashProcess;
    const startup = new AbortController();
    const signal = AbortSignal.any([
      startup.signal,
      AbortSignal.timeout(process.platform === "win32" ? 30_000 : 6000)
    ]);
    try {
      const [ready] = (await Promise.race([
        once(crashProcess, "message", { signal }),
        once(crashProcess, "exit", { signal }).then(([code, signal]) => {
          throw Error(`Checkpoint fixture exited before listening: ${code}/${signal}`);
        })
      ])) as [{ address: string }];
      crashAddress = ready.address;
      fixtureStartupMs = Date.now() - started;
    } finally {
      startup.abort();
    }
  },
  process.platform === "win32" ? 35_000 : 10_000
);

// Vitest can report a timeout while the scenario still has an open SQLite handle.
let pending: Promise<void> | undefined;
afterAll(async () => {
  // The test reports its own rejection. Wait for its finally block before removal.
  if (pending) await Promise.allSettled([pending]);
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

it("continues a multi-format package after restart and exports the exact retained batches", async () => {
  pending = exerciseRecovery();
  await pending;
});

async function exerciseRecovery() {
  const began = performance.now();
  const owner = "local-owner";
  let db = openDatabase(dbPath);
  let connection = true;
  let app: ReturnType<typeof buildApp> | undefined;
  let firstPass = true;
  let readers = 0;
  let inFlight = 0;
  let peak = 0;
  let pauseOnce = true;
  let releasePaused: (() => void) | undefined;
  let releaseInFlight: (() => void) | undefined;
  const beforeReplacement = new Promise<void>((resolve) => {
    releaseInFlight = resolve;
  });
  const gateway: DocumentAnswerTransport = {
    assertRoute: () => undefined,
    async *stream(request) {
      const system = request.messages[0]!.content;
      const input = request.messages[1]!.content;
      yield { type: "route.selected", route };
      const reading = system.includes("Разбери только эту часть");
      let delta: string;
      if (reading) {
        readers++;
        inFlight++;
        peak = Math.max(peak, inFlight);
        if (pauseOnce && input.includes("Проверка паузы") && input.includes("Line a-1 item")) {
          pauseOnce = false;
          await new Promise<void>((resolve) => {
            releasePaused = resolve;
          });
        } else if (input.includes("Проверка замены")) await beforeReplacement;
        else await new Promise<void>((resolve) => setImmediate(resolve));
        inFlight--;
        const hit = /\[(S\d+)\] [^\n]+\n([^\n]+)/u.exec(input)!;
        const quote = input.split("\n").find((line) => line.startsWith("Итог ")) ?? hit[2]!;
        delta =
          firstPass && input.includes("FAIL_BATCH_ONLY")
            ? "«несуществующий текст» [S999999]"
            : `«${quote.slice(0, 75)}» [${hit[1]}]`;
      } else {
        delta = /«[^»]+» \[S\d+\]/u.exec(input)![0];
      }
      yield { type: "text.delta", delta };
      yield {
        type: "response.completed",
        usage: { inputTokens: 40, outputTokens: 5 },
        provider: "fixture",
        model: "fixture",
        finishReason: "stop",
        route,
        calculatedCost: null
      };
    }
  };
  const config = loadServerConfig({
    NODE_ENV: "test",
    MODEL_PROVIDER: "mock",
    MODEL_PROVIDER_ID: "mock"
  });
  const runtime = await buildModelRuntime(config);
  let workCoordinator: ManagerWorkCoordinator;
  function build() {
    const library = new DocumentLibraryStore(db.sqlite);
    const store = new DocumentAnswerStore(db.sqlite);
    const projects = new ProjectStore(db.sqlite);
    const work = new ManagerWorkStore(db.sqlite);
    workCoordinator = new ManagerWorkCoordinator({
      store: work,
      projects,
      policy: new PolicyStore(db.sqlite),
      emergency: new EmergencyStopStore(db.sqlite),
      gateway: runtime.gateway,
      manager: runtime.manager,
      ownerBudget: new AccountStore(db.sqlite)
    });
    app = buildApp({
      config,
      database: db,
      projectStore: projects,
      generalChatStore: new GeneralChatStore(db.sqlite),
      managerWorkStore: work,
      managerWorkCoordinator: workCoordinator,
      documentLibrary: library,
      documentAnswerService: new DocumentAnswerService(
        library,
        store,
        gateway,
        new ChatService({
          preferredProvider: "fixture",
          preferredModelAlias: "fixture",
          fallbackAllowed: false
        }),
        { reserve: () => true, reconcile: () => undefined, uncertain: () => undefined }
      )
    });
    return app;
  }
  try {
    const project = new ProjectStore(db.sqlite).createProject("Package", "source-pack", owner)
      .project.id;
    const base = `/api/v1/projects/${project}/document-library`;
    const original = build();
    const fileIds: string[] = [];
    const inputs: Array<{ name: string; bytes: number; sha256: string; pages: number | null }> = [];
    const evidenceDir = process.env.KOSWORK_DOCUMENT_EVIDENCE_DIR;
    if (evidenceDir) mkdirSync(join(evidenceDir, "originals"), { recursive: true });
    const record = (name: string, bytes: Buffer, pages: number | null) => {
      inputs.push({
        name,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        pages
      });
      if (evidenceDir) writeFileSync(join(evidenceDir, "originals", name), bytes);
    };
    let size = 0;
    const pagesPerPdf = 144;
    const totalPages = 4 * pagesPerPdf;
    const totalChunks = totalPages + 2;
    for (const part of ["a", "b", "c", "d"]) {
      const texts = Array.from({ length: pagesPerPdf }, (_, index) =>
        [
          `Line ${part}-${index + 1} item 00123 amount 19 700`,
          ...(part === "b" && index === 62 ? ["FAIL_BATCH_ONLY"] : []),
          ...Array.from(
            { length: 14 },
            (_, line) => `Row ${line + 1} ${"documented terms ".repeat(3)}`
          )
        ].join("\n")
      );
      const bytes = pdf(texts);
      const name = `supplier-${part}.pdf`;
      const added = await original.inject({
        method: "POST",
        url: base,
        headers: {
          "content-type": "application/octet-stream",
          "x-kosmora-file-name": name
        },
        payload: bytes
      });
      expect(added.statusCode).toBe(201);
      const { id } = added.json<{ id: string }>();
      const indexed = await original.inject({
        method: "PUT",
        url: `${base}/${id}/index`,
        payload: { pages: texts.map((text, i) => ({ page: i + 1, text })) }
      });
      expect(indexed.statusCode, indexed.body).toBe(200);
      record(name, bytes, texts.length);
      size += bytes.length;
      fileIds.push(id);
    }
    for (const [name, text] of [
      ["proposal.csv", "Артикул,Сумма\n00123,19 700"],
      ["conditions.txt", "Поставщик: Альфа\nИтог 19 700, кроме доставки."]
    ] as const) {
      const bytes = Buffer.from(text);
      const added = await original.inject({
        method: "POST",
        url: base,
        headers: {
          "content-type": "application/octet-stream",
          "x-kosmora-file-name": name
        },
        payload: bytes
      });
      expect(added.statusCode, added.body).toBe(201);
      const { id } = added.json<{ id: string }>();
      expect(
        (
          await original.inject({
            method: "PUT",
            url: `${base}/${id}/index`,
            payload: { pages: [{ page: null, text }] }
          })
        ).statusCode
      ).toBe(200);
      record(name, bytes, null);
      size += bytes.length;
      fileIds.push(id);
    }
    const created = await original.inject({
      method: "POST",
      url: base + "/answers",
      payload: {
        mode: "deep",
        question: "Сверь суммы и условия.",
        file_ids: fileIds
      }
    });
    expect(created.statusCode).toBe(202);
    const { id: firstId } = created.json<{ id: string }>();
    const history = new DocumentAnswerStore(db.sqlite);
    const first = await vi.waitFor(
      () => {
        const item = history.get(project, owner, firstId)!;
        expect(item.status).toBe("done");
        return item;
      },
      { timeout: 7000 }
    );
    expect(first.coverage!.failed_chunks).toBeGreaterThan(0);
    expect(first.coverage!.total_chunks).toBe(totalChunks);
    expect(first.coverage!.files.reduce((n, f) => n + (f.bytes ?? 0), 0)).toBe(size);
    expect(size).toBeGreaterThan(500_000);
    expect(peak).toBe(3);
    const incomplete = await original.inject(`${base}/answers/${firstId}/analysis.ndjson`);
    expect(incomplete.body).toContain('"type":"failed_batch"');
    expect(incomplete.body).toContain('"error":"INVALID_EVIDENCE"');
    expect(incomplete.body).toContain('"page":63');
    const firstReaders = readers;
    await original.close();
    db.close();
    connection = false;
    const checkpoint = performance.now();
    console.info("Checkpoint preparation ms", Math.round(checkpoint - began));

    db = openDatabase(dbPath);
    connection = true;
    await runMigrations(db);
    firstPass = false;
    const restarted = build();
    const retryUrl = `${base}/answers/${firstId}/retry`;
    const kick = () =>
      restarted.inject({
        method: "POST",
        url: retryUrl,
        payload: { retry_request_id: "recovery-demo" }
      });
    const [result, simultaneous] = await Promise.all([kick(), kick()]);
    expect(result.statusCode, result.body).toBe(202);
    const { id: newId } = result.json<{ id: string }>();
    expect(simultaneous.json<{ id: string }>().id).toBe(newId);
    expect((await kick()).json<{ id: string }>().id).toBe(newId);
    const reloaded = new DocumentAnswerStore(db.sqlite);
    const last = await vi.waitFor(
      () => {
        const item = reloaded.get(project, owner, newId)!;
        expect(item.status, item.error_code ?? "").toBe("done");
        return item;
      },
      { timeout: 7000 }
    );
    expect(reloaded.get(project, owner, firstId)).toEqual(first);
    expect(last.coverage).toMatchObject({
      failed_chunks: 0,
      analyzed_chunks: totalChunks,
      reused_chunks: first.coverage!.analyzed_chunks
    });
    expect(last.coverage!.files.reduce((n, f) => n + (f.analyzed_pages ?? 0), 0)).toBe(totalPages);
    const replayDispatches = readers - firstReaders;
    expect(replayDispatches).toBe(1);
    expect(last.answer).toContain("00123 amount 19 700");
    const exported = await restarted.inject(`${base}/answers/${newId}/analysis.ndjson`);
    expect(exported.statusCode).toBe(200);
    const lines = exported.body.trim().split("\n");
    expect(lines).toHaveLength(firstReaders + 1);
    expect(lines.at(-1)).toContain("кроме доставки");
    const { result: artifact } = JSON.parse(lines[1]!) as {
      result: { fragments: Array<{ page: number; current_fragment_url: string }> };
    };
    const policy = new PolicyStore(db.sqlite);
    policy.ensureProfile(project);
    policy.updateProfile({
      projectId: project,
      baseLevel: "A2",
      overrides: [],
      expectedVersion: 1
    });
    const chat = new GeneralChatStore(db.sqlite).createChat(
      "Сравни сохранённый пакет",
      "document-work-fixture",
      owner,
      [
        {
          name: "offers.json",
          content: JSON.stringify({
            requirements: [{ itemId: "00123", label: "Крепёж", quantity: 1, unit: "шт" }],
            offers: [
              {
                supplier: "Альфа",
                currency: "RUB",
                additionalCosts: [{ label: "включая доставку", amount: 0 }],
                lines: [{ itemId: "00123", quantity: 1, unit: "шт", unitPrice: 19700 }]
              },
              { supplier: "Бета", currency: "USD", additionalCosts: [], lines: [] }
            ]
          })
        }
      ]
    );
    const workBase = `/api/v1/projects/${project}/work`;
    const handoff = {
      client_request_id: "large-document-work",
      chat_id: chat.chat.id,
      message_id: chat.userMessage.id,
      attachment_indexes: [0],
      materials_version: 0,
      document_run: {
        id: last.id,
        version: last.updated_at,
        sources_sha256: last.coverage!.sources_sha256
      }
    };
    const premature = await restarted.inject({
      method: "POST",
      url: workBase + "/supplier-handoff",
      payload: {
        ...handoff,
        document_run: {
          id: first.id,
          version: first.updated_at,
          sources_sha256: first.coverage!.sources_sha256
        }
      }
    });
    expect(premature.statusCode, premature.body).toBe(409);
    const workResponse = await restarted.inject({
      method: "POST",
      url: workBase + "/supplier-handoff",
      payload: handoff
    });
    expect(workResponse.statusCode, workResponse.body).toBe(201);
    const workId = workResponse.json<{ id: string }>().id;
    await workCoordinator!.execute(workId, owner);
    const downloads: Record<string, string> = {};
    for (const artifactName of [
      "supplier-comparison.csv",
      "supplier-comparison.md",
      "supplier-evidence.json"
    ]) {
      const file = await restarted.inject(`${workBase}/${workId}/files/${artifactName}`);
      expect(file.statusCode, file.body).toBe(200);
      downloads[artifactName] = file.body;
    }
    const workProof = JSON.parse(downloads["supplier-evidence.json"]!) as SupplierWorkEvidence;
    expect(workProof.documents).toMatchObject({
      analysis: {
        ...handoff.document_run,
        reused_chunks: first.coverage!.analyzed_chunks,
        analyzed_chunks: totalChunks,
        batches: firstReaders
      }
    });
    expect(downloads["supplier-comparison.csv"]).toContain("19700");
    expect(
      workProof.documents?.fields.find((field) => field.reason_code === "delivery_conflict")
    ).toMatchObject({ value: "Итог 19 700, кроме доставки." });
    expect(last.coverage!.indexed_chunks_read).toBe(first.coverage!.failed_chunks);
    if (evidenceDir) {
      for (const [name, content] of Object.entries(downloads))
        writeFileSync(join(evidenceDir, name), content);
    }
    const sourceUrl = artifact.fragments[0]!.current_fragment_url;
    const originalSource = await restarted.inject(sourceUrl);
    expect(originalSource.statusCode, originalSource.body).toBe(200);
    const location = originalSource.json<{ page: number; content: string }>();
    expect(location.page).toBe(1);
    expect(location.content).toContain("00123");
    expect(
      (await restarted.inject(sourceUrl.replace(/sha256=[a-f0-9]+/u, "sha256=" + "b".repeat(64))))
        .statusCode
    ).toBe(410);
    expect((await restarted.inject(sourceUrl.replace(project, "another-project"))).statusCode).toBe(
      404
    );
    expect(lines[0]).toContain(`"analyzed_pages":${pagesPerPdf}`);
    expect([...reloaded.batches({ ...last, owner_id: "other-owner" })]).toEqual([]);
    process.stdout.write(
      `Large document fixture: ${size} bytes, ${totalPages} PDF pages, ${totalChunks} chunks, ${firstReaders} analysis batches, 1 replay dispatch\n`
    );
    const pauseRun = await restarted.inject({
      method: "POST",
      url: base + "/answers",
      payload: {
        mode: "deep",
        question: "Проверка паузы.",
        file_ids: [fileIds[0]!]
      }
    });
    expect(pauseRun.statusCode).toBe(202);
    const { id: pausedId } = pauseRun.json<{ id: string }>();
    await vi.waitFor(() => {
      expect(releasePaused).toBeTypeOf("function");
      expect(reloaded.get(project, owner, pausedId)!.coverage!.analyzed_chunks).toBeGreaterThan(0);
    });
    const pausePath = `${base}/answers/${pausedId}/pause`;
    expect((await restarted.inject({ method: "POST", url: pausePath })).json()).toEqual({
      status: "paused"
    });
    const confirmed = reloaded.get(project, owner, pausedId)!;
    expect(confirmed.error_code).toBe("PAUSED");
    releasePaused?.();
    await vi.waitFor(() => expect(inFlight).toBe(0));
    expect(reloaded.get(project, owner, pausedId)).toEqual(confirmed);
    releasePaused = undefined;
    await restarted.close();
    db.close();
    connection = false;

    if (!child) throw Error("Checkpoint fixture is missing");
    let crashed: { saved: string; chunks: number };
    {
      const committed = once(child, "message", { signal: AbortSignal.timeout(6000) });
      const response = fetch(crashAddress + base + "/answers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "deep",
          question: "Проверка аварийного рестарта.",
          file_ids: [fileIds[1]]
        })
      }).then(
        () => "response",
        () => "disconnected"
      );
      [crashed] = (await committed) as [typeof crashed];
      expect(crashed.chunks).toBeGreaterThan(0);
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      expect(await exited).toEqual([null, "SIGKILL"]);
      expect(await response).toBe("disconnected");
    }

    db = openDatabase(dbPath);
    connection = true;
    await runMigrations(db);
    const crashStore = new DocumentAnswerStore(db.sqlite);
    expect(crashStore.recoverInterrupted()).toBe(1);
    expect(crashStore.get(project, owner, crashed.saved)).toMatchObject({
      status: "failed",
      error_code: "INTERRUPTED_UNCERTAIN",
      coverage: { analyzed_chunks: crashed.chunks }
    });
    const resumedApp = build();
    const crashRetryUrl = `${base}/answers/${crashed.saved}/retry`;
    const beforeCrashRetry = readers;
    const crashRequests = await Promise.all(
      [0, 1].map(() =>
        resumedApp.inject({
          method: "POST",
          url: crashRetryUrl,
          payload: { retry_request_id: "crash-retry-two-tabs" }
        })
      )
    );
    expect(crashRequests.map((item) => item.statusCode)).toEqual([202, 202]);
    const crashId = crashRequests[0]!.json<{ id: string }>().id;
    expect(crashRequests[1]!.json<{ id: string }>().id).toBe(crashId);
    const crashRecovered = await vi.waitFor(
      () => {
        const item = crashStore.get(project, owner, crashId)!;
        expect(item.status, item.error_code ?? "").toBe("done");
        return item;
      },
      { timeout: 5000 }
    );
    const crashDispatches = readers - beforeCrashRetry;
    expect(crashRecovered.coverage).toMatchObject({
      analyzed_chunks: pagesPerPdf,
      indexed_chunks_read: pagesPerPdf - crashed.chunks,
      reused_chunks: crashed.chunks,
      failed_chunks: 0
    });
    const crashBatchCount = [...crashStore.batches(crashRecovered)].length;
    expect(crashDispatches).toBe(crashBatchCount - 1);
    const afterPause = await resumedApp.inject({
      method: "POST",
      url: `${base}/answers/${pausedId}/retry`,
      payload: { retry_request_id: "paused-after-restart" }
    });
    expect(afterPause.statusCode, afterPause.body).toBe(202);
    const resumedStore = new DocumentAnswerStore(db.sqlite);
    const resumedId = afterPause.json<{ id: string }>().id;
    const resumed = await vi.waitFor(() => {
      const item = resumedStore.get(project, owner, resumedId)!;
      expect(item.status, item.error_code ?? "").toBe("done");
      return item;
    });
    expect(resumedStore.get(project, owner, pausedId)).toEqual(confirmed);
    expect(resumed.coverage).toMatchObject({
      analyzed_chunks: pagesPerPdf,
      reused_chunks: confirmed.coverage!.analyzed_chunks,
      failed_chunks: 0
    });

    const removedUrl = `${base}/${fileIds[0]}`;
    expect((await resumedApp.inject({ method: "DELETE", url: removedUrl })).statusCode).toBe(204);
    const originalAfterRemoval = await resumedApp.inject(removedUrl + "/download");
    const fragmentAfterRemoval = await resumedApp.inject(sourceUrl);
    expect(originalAfterRemoval.statusCode).toBe(404);
    expect(fragmentAfterRemoval.statusCode).toBe(404);
    const readersBeforeRefusal = readers;
    const missingRetry = await resumedApp.inject({
      method: "POST",
      url: `${base}/answers/${pausedId}/retry`,
      payload: { retry_request_id: "after-original-removal" }
    });
    expect(missingRetry.statusCode, missingRetry.body).toBe(422);
    expect(missingRetry.json()).toEqual({ error: { code: "INVALID_SOURCES" } });
    expect(readers).toBe(readersBeforeRefusal);
    expect(resumedStore.get(project, owner, pausedId)).toEqual(confirmed);

    const beforeReplacementReaders = readers;
    const pendingReplacement = await resumedApp.inject({
      method: "POST",
      url: base + "/answers",
      payload: { mode: "deep", question: "Проверка замены", file_ids: [fileIds[2]] }
    });
    expect(pendingReplacement.statusCode).toBe(202);
    const removedRun = pendingReplacement.json<{ id: string }>().id;
    await vi.waitFor(() => expect(readers - beforeReplacementReaders).toBe(3));
    expect(
      (await resumedApp.inject({ method: "DELETE", url: `${base}/${fileIds[2]}` })).statusCode
    ).toBe(204);
    const replacementText = "Replacement item 00123 amount 22 900";
    const replacement = await resumedApp.inject({
      method: "POST",
      url: base,
      payload: pdf([replacementText]),
      headers: {
        "content-type": "application/octet-stream",
        "x-kosmora-file-name": "supplier-c.pdf"
      }
    });
    expect(replacement.statusCode).toBe(201);
    const replacementId = replacement.json<{ id: string }>().id;
    expect(replacementId).not.toBe(fileIds[2]);
    expect(
      (
        await resumedApp.inject({
          method: "PUT",
          url: `${base}/${replacementId}/index`,
          payload: { pages: [{ page: 1, text: replacementText }] }
        })
      ).statusCode
    ).toBe(200);
    releaseInFlight?.();
    const stopped = await vi.waitFor(() => {
      const current = resumedStore.get(project, owner, removedRun)!;
      expect(current.status).toBe("failed");
      return current;
    });
    expect(stopped.error_code).toBe("INVALID_SOURCES");
    expect(stopped.coverage?.analyzed_chunks).toBe(0);
    expect(stopped.coverage?.indexed_chunks_read).toBeGreaterThan(0);
    expect(readers - beforeReplacementReaders).toBe(3);
    const refusedReplacement = await resumedApp.inject({
      method: "POST",
      url: `${base}/answers/${removedRun}/retry`,
      payload: { retry_request_id: "after-replacing-supplier" }
    });
    expect(refusedReplacement.statusCode).toBe(422);
    expect(
      (await resumedApp.inject(`${workBase}/${workId}/files/supplier-comparison.csv`)).body
    ).toBe(downloads["supplier-comparison.csv"]);

    console.info("Checkpoint recovery ms", Math.round(performance.now() - checkpoint));
    if (evidenceDir) {
      writeFileSync(join(evidenceDir, "document-partial.ndjson"), incomplete.rawPayload);
      writeFileSync(join(evidenceDir, "document-recovered.ndjson"), exported.rawPayload);
      writeFileSync(
        join(evidenceDir, "document-run.json"),
        JSON.stringify(
          {
            inputs,
            total_bytes: size,
            initial_batch_dispatches: firstReaders,
            crash_fixture_startup_ms: fixtureStartupMs,
            peak_vitest_worker_rss_kib: process.resourceUsage().maxRSS,
            published_work_id: workId,
            replay_dispatches: replayDispatches,
            initial_coverage: first.coverage,
            recovered_coverage: last.coverage,
            crash: {
              exit_signal: "SIGKILL",
              original_http: "disconnected",
              incomplete_id: crashed.saved,
              retry_id: crashId,
              replay_http: crashRequests.map((item) => item.statusCode),
              reused_batches: crashBatchCount - crashDispatches,
              provider_batch_dispatches: crashDispatches,
              coverage: crashRecovered.coverage
            },
            replacement: {
              run_id: removedRun,
              previous_file: fileIds[2],
              replacement_file: replacementId,
              provider_batches_in_flight: readers - beforeReplacementReaders,
              error: stopped.error_code,
              committed_chunks: stopped.coverage?.analyzed_chunks,
              indexed_chunks_read: stopped.coverage?.indexed_chunks_read,
              retry_http: refusedReplacement.statusCode
            },
            paused_coverage: confirmed.coverage,
            resumed_coverage: resumed.coverage,
            original_http_after_removal: originalAfterRemoval.statusCode,
            source_fragment_http_after_removal: fragmentAfterRemoval.statusCode,
            retry_http_after_removal: missingRetry.statusCode,
            retry_error_after_removal: missingRetry.json<{ error: { code: string } }>().error.code,
            exact_quotes: { item: "00123 amount 19 700", condition: "кроме доставки" }
          },
          null,
          2
        ) + "\n"
      );
    }
  } finally {
    try {
      await app?.close();
    } finally {
      if (connection) db.close();
    }
  }
}
