/**
 * Runnable Koscode workbench acceptance on a local synthetic git repository.
 *
 * Exercises the production CodeAgentService and real HTTP routes with a real
 * Node test run inside an isolated git repository. No model provider, external
 * GitHub or OCI image is used. The opt-in live GitHub script remains separate:
 * it requires an assigned test repository, GH_TOKEN and a pinned OCI image.
 *
 * Run:
 *   pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { ManagerService } from "@cosmora/core";
import {
  EmergencyStopStore,
  PolicyStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import {
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  OpenAICompatibleAdapter
} from "@cosmora/model-gateway";
import type { ModelRegistryEntry } from "@cosmora/contracts";
import {
  computeCodeAgentSnapshotDigest,
  createCodeAgentExecutorServer,
  createCodeAgentHttpExecutor,
  createCodeAgentWorkspaceRunner,
  renderCodeAgentUnifiedDiff,
  type CodeAgentWorkspaceRunner
} from "@cosmora/tool-runtime";
import { AccountStore } from "../src/account-settings/account-store.js";
import { SharedOwnerBudget } from "../src/account-settings/shared-owner-budget.js";
import { configuredCodeAgentExecutor } from "../src/code-agent/executor.js";
import { CodeAgentService } from "../src/code-agent/service.js";
import { CodeAgentStore } from "../src/code-agent/store.js";
import { registerCodeAgentRoutes } from "../src/code-agent/routes.js";
import { GithubDraftStore, GithubIntegration } from "../src/github-integration.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";

const repository = "fixture-owner/koscode-synthetic";
const sources: Record<string, string> = {
  "src/add.mjs": "export const add = (a, b) => a - b;\n",
  "src/add.test.mjs":
    "import assert from 'node:assert/strict';\nimport { add } from './add.mjs';\nconst baselineSum = add(2, 3);\nassert.equal(baselineSum, 5, 'baseline sum must be five');\n",
  "README.md": "# Synthetic workbench fixture\n",
  ".env": "SYNTHETIC_PRIVATE_VALUE=excluded from the workbench fixture\n"
};
const browserFixture = process.env.KOSCODE_RUN_BROWSER_FIXTURE === "1";
const directories: string[] = [];
// Migrate an empty database once. Only copy after close so no live WAL or
// account state is shared between otherwise independent Git workbenches.
let schemaPath: string;
beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), "oc5-koscode-schema-"));
  directories.push(directory);
  schemaPath = join(directory, "empty.sqlite");
  const seed = openDatabase(schemaPath);
  try {
    await runMigrations(seed);
  } finally {
    seed.close();
  }
});
afterAll(async () => {
  await Promise.all(directories.map((d) => rm(d, { recursive: true, force: true })));
});

/** A real local git repository holding the small function and its test. */
async function createTestRepository(entries: Record<string, string> = sources) {
  const directory = await mkdtemp(join(tmpdir(), "oc5-koscode-test-repo-"));
  directories.push(directory);
  const command = (args: string[], input?: string, gitEnv?: Record<string, string>) =>
    execFileSync(
      "git",
      [
        "-C",
        directory,
        "-c",
        "core.autocrlf=false",
        "-c",
        "user.email=oc5@example.invalid",
        "-c",
        "user.name=OpenCode 5",
        ...args
      ],
      {
        encoding: "utf8",
        ...(input === undefined ? {} : { input }),
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2026-12-01T10:00:00Z",
          GIT_COMMITTER_DATE: "2026-12-01T10:00:00Z",
          ...gitEnv
        }
      }
    );
  const git = (...args: string[]) => command(args).trim();
  await mkdir(join(directory, "src"), { recursive: true });
  for (const [path, content] of Object.entries(entries))
    await writeFile(join(directory, path), content, "utf8");
  git("init", "-q", "--initial-branch=main");
  git("add", "--force", "--", ".");
  git("commit", "-qm", "baseline: small function and its test");
  const revision = (ref: string) => {
    const [sha, tree] = git("show", "-s", "--format=%H %T", "--end-of-options", ref, "--").split(
      " "
    );
    if (!sha || !tree) throw Error("Missing Git fixture revision");
    return { sha, tree };
  };
  const { sha: baseSha, tree: baseTree } = revision("HEAD");
  return { git, command, revision, baseSha, baseTree };
}

async function harness(
  repo: Awaited<ReturnType<typeof createTestRepository>>,
  runner: CodeAgentWorkspaceRunner,
  proposalDiff?: string,
  loseAfter: "commit" | "ref" | "pr" = "pr",
  repair?: { path: string; old_text: string; new_text: string }
) {
  const { baseSha, baseTree, git, command } = repo;
  const directory = await mkdtemp(join(tmpdir(), "oc5-koscode-workbench-"));
  directories.push(directory);
  const pathToDatabase = join(directory, "workbench.sqlite");
  await copyFile(schemaPath, pathToDatabase);
  const database = openDatabase(pathToDatabase);
  const projects = new ProjectStore(database.sqlite),
    policy = new PolicyStore(database.sqlite),
    emergency = new EmergencyStopStore(database.sqlite),
    store = new CodeAgentStore(database.sqlite),
    drafts = new GithubDraftStore(database.sqlite);
  const project = projects.createProject("Koscode workbench acceptance", "oc5").project.id;
  policy.ensureProfile(project);
  policy.updateProfile({ projectId: project, baseLevel: "A2", overrides: [], expectedVersion: 1 });
  const githubCalls: Array<{ method: string; path: string }> = [];
  let lost = false;
  const writtenPulls: {
    html_url: string;
    draft: boolean;
    head: { sha: string; ref: string; repo: { full_name: string } };
    base: { ref: string; repo: { full_name: string } };
    body: string;
  }[] = [];
  const github = new GithubIntegration({
    repository,
    token: "fixture-token",
    fetchImplementation: (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      assert(url.pathname.startsWith(`/repos/${repository}`));
      const path = url.pathname.slice(`/repos/${repository}`.length);
      const method = init?.method ?? "GET";
      githubCalls.push({ method, path });
      assert.equal(url.origin, "https://api.github.com");
      let value: unknown;
      const missing = () => Promise.resolve(Response.json({}, { status: 404 }));
      const failAfter = (stage: typeof loseAfter) => {
        if (lost || loseAfter !== stage) return false;
        lost = true;
        return true;
      };
      const lostResponse = () => Promise.reject(Error("Fixture lost the response after writing"));
      if (path.startsWith("/git/ref/heads/")) {
        const ref = `refs/heads/${decodeURIComponent(path.slice(15))}`;
        try {
          value = {
            ref,
            object: { type: "commit", sha: git("rev-parse", "--verify", "--quiet", ref) }
          };
        } catch {
          return missing();
        }
      } else if (path.startsWith("/git/commits/")) {
        const sha = path.split("/").at(-1)!;
        try {
          const [, tree, parents] = git("show", "-s", "--format=%H %T %P", sha).split(" ");
          value = { sha, tree: { sha: tree }, parents: parents ? [{ sha: parents }] : [] };
        } catch {
          return missing();
        }
      } else if (path.startsWith("/commits/")) {
        const { sha: commit, tree } = repo.revision(decodeURIComponent(path.split("/").at(-1)!));
        value = { sha: commit, commit: { tree: { sha: tree } } };
      } else if (path.startsWith("/git/trees/")) {
        const sha = path.split("/").at(-1)!;
        value = {
          sha,
          truncated: false,
          tree: command(["ls-tree", "-r", "-z", sha])
            .split("\0")
            .filter(Boolean)
            .map((entry) => {
              const [meta, path] = entry.split("\t");
              const [mode, type, sha] = meta!.split(" ");
              return { path, mode, type, sha };
            })
        };
      } else if (path.startsWith("/git/blobs/")) {
        const sha = path.split("/").at(-1)!;
        const content = command(["cat-file", "blob", sha]);
        value = {
          sha,
          encoding: "base64",
          content: Buffer.from(content).toString("base64"),
          size: Buffer.byteLength(content)
        };
      } else if (path === "/git/trees" && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          base_tree: string;
          tree: { path: string; content: string; mode: string }[];
        };
        expect(body.base_tree).toBe(baseTree);
        for (const { path, content, mode } of body.tree) {
          expect(Object.hasOwn(sources, path)).toBe(true);
          const sha = command(["hash-object", "-w", "--stdin"], content).trim();
          git("update-index", "--cacheinfo", mode, sha, path);
        }
        try {
          value = { sha: git("write-tree") };
        } finally {
          git("read-tree", baseSha);
        }
      } else if (path === "/git/commits" && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          tree: string;
          parents: string[];
          message: string;
          author?: { name: string; email: string; date: string };
          committer?: { name: string; email: string; date: string };
        };
        expect(body.parents).toEqual([baseSha]);
        const sha =
          body.author && body.committer
            ? command(["commit-tree", body.tree, "-p", baseSha, "-F", "-"], body.message + "\n", {
                GIT_AUTHOR_NAME: body.author.name,
                GIT_AUTHOR_EMAIL: body.author.email,
                GIT_AUTHOR_DATE: body.author.date,
                GIT_COMMITTER_NAME: body.committer.name,
                GIT_COMMITTER_EMAIL: body.committer.email,
                GIT_COMMITTER_DATE: body.committer.date
              }).trim()
            : git("commit-tree", body.tree, "-p", baseSha, "-m", body.message);
        if (failAfter("commit")) return lostResponse();
        value = { sha };
      } else if (path === "/git/refs" && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          ref: string;
          sha: string;
        };
        expect(body.ref).toMatch(/^refs\/heads\/kosmora\/change-/u);
        git("update-ref", body.ref, body.sha, "");
        if (failAfter("ref")) return lostResponse();
        value = { ref: body.ref, object: { type: "commit", sha: body.sha } };
      } else if (path === "/pulls" && method === "POST") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          head: string;
          base: string;
          draft: boolean;
          body: string;
        };
        expect(body.draft).toBe(true);
        writtenPulls.push({
          html_url: `https://github.com/${repository}/pull/1`,
          draft: true,
          head: {
            sha: git("rev-parse", "refs/heads/" + body.head),
            ref: body.head,
            repo: { full_name: repository }
          },
          base: { ref: body.base, repo: { full_name: repository } },
          body: body.body
        });
        if (failAfter("pr")) return lostResponse();
        value = writtenPulls.at(-1);
      } else if (path === "/pulls") {
        expect(url.searchParams.get("state")).toBe("all");
        value = writtenPulls.filter(
          (pr) => url.searchParams.get("head") === `fixture-owner:${pr.head.ref}`
        );
      } else if (path === "" || path === "/") value = { default_branch: "main", private: true };
      else throw new Error(`Unexpected GitHub fixture call ${method} ${path}`);
      return Promise.resolve(
        new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } })
      );
    }
  });
  const modelEntry: ModelRegistryEntry = {
    provider_id: "fixture",
    model_id: "fixture-code",
    aliases: [],
    protocol: "openai-compatible",
    status: "active",
    roles: ["analyst"],
    task_types: ["manager_work_draft"],
    capabilities: { streaming: true, structured_output: false, tool_calling: false, vision: false },
    context_window_tokens: 64000,
    max_output_tokens: 2000,
    quality_tier: 1,
    latency_tier: 1,
    pricing: null,
    privacy: { confidential_compatible: false, training_usage: "unknown", retention: "unknown" },
    source: {
      kind: "authorized_discovery",
      verified_at: "2026-10-08T00:00:00.000Z",
      valid_until: "2099-10-08T00:00:00.000Z",
      reference: "synthetic Git workbench"
    }
  };
  const prompts: Record<string, unknown>[] = [];
  const adapter = new OpenAICompatibleAdapter({
    id: modelEntry.provider_id,
    model: modelEntry.model_id,
    apiKey: "fixture-only",
    baseUrl: "https://unused.invalid",
    fetchImplementation: (_url, init) => {
      assert(typeof init?.body === "string" && proposalDiff);
      const request = JSON.parse(init.body) as { messages: { role: string; content: string }[] };
      prompts.push(
        JSON.parse(request.messages.find(({ role }) => role === "user")!.content) as Record<
          string,
          unknown
        >
      );
      const content = JSON.stringify(
        prompts.at(-1)?.untrusted_execution_feedback && repair
          ? { summary: "Correct the off-by-one error from the observed failure", edits: [repair] }
          : { summary: "Synthetic first attempt", diff: proposalDiff }
      );
      const chunks = [
        { choices: [{ index: 0, delta: { content } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 40 } }
      ];
      return Promise.resolve(
        new Response(
          chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } }
        )
      );
    }
  });
  const buildService = () =>
    new CodeAgentService({
      store,
      drafts,
      github,
      projects,
      policy,
      emergency,
      gateway: new ModelGateway(
        proposalDiff ? [adapter] : [],
        new ModelRouter(
          new ModelRegistry({
            schema_version: 1,
            registry_version: "koscode-fixture",
            generated_at: new Date().toISOString(),
            entries: proposalDiff ? [modelEntry] : []
          })
        )
      ),
      manager: new ManagerService({
        preferredProvider: modelEntry.provider_id,
        preferredModelAlias: modelEntry.model_id,
        fallbackAllowed: false,
        maxOutputTokens: 1000,
        timeoutMs: 2000
      }),
      runner,
      ownerBudget: new SharedOwnerBudget(new AccountStore(database.sqlite), projects)
    });
  let service = buildService();
  const buildApp = () => {
    const app = Fastify();
    registerCodeAgentRoutes(app, service, (request) =>
      request.headers["x-fixture-owner"] === "other"
        ? { ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: "other-owner", actor_id: "other-owner" }
        : LOCAL_DEVELOPMENT_IDENTITY
    );
    return app;
  };
  let app = buildApp();
  const root = `/api/v1/projects/${project}/code-agent`;
  const call = async <T = ReturnType<typeof service.view>>(
    suffix: string,
    body: unknown,
    expectedStatus = 200
  ): Promise<T> => {
    const response = await app.inject({
      method: "POST",
      url: root + suffix,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify(body)
    });
    expect(response.statusCode, response.body).toBe(expectedStatus);
    return response.json<T>();
  };
  const get = (id: string) => store.get(id, LOCAL_DEVELOPMENT_IDENTITY.owner_id)!;
  const view = async (id: string) =>
    (await app.inject({ url: `${root}/${id}` })).json<Record<string, unknown>>();
  const wait = async (id: string, status: string) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (get(id).status === status) {
        await service.whenIdle();
        return get(id);
      }
      if (get(id).status === "failed")
        throw new Error(`${get(id).error ?? "RUN_FAILED"}: ${JSON.stringify(githubCalls)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `WAIT_TIMEOUT_${status}: status=${get(id).status} error=${get(id).error} draft=${get(id).draft?.status} log=${JSON.stringify(get(id).log.slice(-4))}`
    );
  };
  return {
    close: () => app.close(),
    listen: () => app.listen({ host: "127.0.0.1", port: 0 }),
    list: () => store.list(project, LOCAL_DEVELOPMENT_IDENTITY.owner_id),
    project,
    async reopen() {
      await app.close();
      service = buildService();
      app = buildApp();
    },
    read: (path: string, foreign = false) =>
      app.inject({
        url: root + path,
        ...(foreign ? { headers: { "x-fixture-owner": "other" } } : {})
      }),
    foreign: (id: string) =>
      app.inject({ url: `${root}/${id}`, headers: { "x-fixture-owner": "other" } }),
    writtenPulls,
    prompts,

    call,
    get,
    view,
    wait,
    githubCalls,
    database
  };
}

function nodeFixtureRunner(
  expectedPaths: string[],
  testPath: string,
  onRun?: () => void
): CodeAgentWorkspaceRunner {
  return {
    async run(input) {
      const workspace = await mkdtemp(join(tmpdir(), "koscode-checked-snapshot-"));
      const command = [
        "--permission",
        "--allow-fs-read=.",
        "--test",
        "--test-isolation=none",
        testPath
      ];
      const digest = computeCodeAgentSnapshotDigest(input.files);
      expect(digest).toBe(input.expectedDigest);
      const snapshot = new Map(input.files.map(({ path, content }) => [path, content]));
      expect([...snapshot.keys()].sort()).toEqual([...expectedPaths].sort());
      const at = new Date().toISOString();
      try {
        await mkdir(join(workspace, "src"));
        for (const [path, content] of snapshot)
          await writeFile(join(workspace, path), content, "utf8");
        const result = spawnSync(process.execPath, command, {
          cwd: workspace,
          encoding: "utf8",
          env: {},
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"]
        });
        expect(result.error).toBeUndefined();
        onRun?.();
        return {
          status: result.status === 0 ? "passed" : "failed",
          snapshotDigest: digest,
          exitCode: result.status,
          cleanupVerified: true,
          stdout: result.stdout,
          stderr: result.stderr,
          truncated: false,
          journal: [{ at, event: "started", detail: ["node", ...command].join(" ") }]
        };
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    }
  };
}

describe("OC5 Koscode workbench local acceptance", () => {
  it("browses allowed text from the confirmed Git tree and refuses a moved base before model dispatch", async () => {
    const repo = await createTestRepository();
    const f = await harness(repo, {
      run: () => {
        throw Error("Unexpected executor");
      }
    });
    try {
      const tree = await f.read("/repository?ref=main");
      expect(tree.statusCode, tree.body).toBe(200);
      expect(tree.headers["cache-control"]).toBe("private, no-store");
      expect(tree.json()).toMatchObject({
        base_sha: repo.baseSha,
        paths: ["README.md", "src/add.mjs", "src/add.test.mjs"],
        total_count: 3
      });
      const base = "/repository?ref=main&expected_base_sha=" + repo.baseSha;
      expect((await f.read(base + "&query=SRC%2FADD")).json<{ paths: string[] }>().paths).toEqual([
        "src/add.mjs",
        "src/add.test.mjs"
      ]);
      expect((await f.read(base + "&path=src%2Fadd.mjs")).json()).toMatchObject({
        path: "src/add.mjs",
        content: sources["src/add.mjs"]
      });
      const before = f.githubCalls.length;
      expect((await f.read(base + "&path=.env")).statusCode).toBe(400);
      expect((await f.read(base, true)).statusCode).toBe(404);
      expect(f.githubCalls).toHaveLength(before);
      const unsuppliedBase = await f.read("/repository?ref=main&path=src%2Fadd.mjs");
      expect(unsuppliedBase.statusCode).toBe(400);
      repo.git("commit", "--allow-empty", "-qm", "move branch after review");
      expect((await f.read(base + "&path=src%2Fadd.mjs")).json()).toMatchObject({
        error: { code: "GITHUB_BASE_CHANGED" }
      });
      const intent = {
        task: "Fix addition",
        base_branch: "main",
        expected_base_sha: repo.baseSha,
        files: ["src/add.mjs"],
        client_request_id: randomUUID()
      };
      const run = await f.call("", intent);
      const failed = await f.wait(run.id, "failed");
      expect(failed.error).toBe("GITHUB_BASE_CHANGED");
      expect(failed.model_run_ids ?? []).toHaveLength(0);
      expect(f.prompts).toHaveLength(0);
      expect((await f.call("", intent)).id).toBe(run.id);
      await f.call("", { ...intent, expected_base_sha: repo.git("rev-parse", "HEAD") }, 409);
    } finally {
      await f.close();
      f.database.close();
    }
  });

  it("pins the prepared revision on reopen even when the initial branch head already moved", async () => {
    const repo = await createTestRepository();
    const f = await harness(repo, {
      run: () => {
        throw Error("Unexpected executor");
      }
    });
    try {
      repo.git("commit", "--allow-empty", "-qm", "move branch before preparation");
      const previouslyRead = await f.call("", {
        task: "Resume without a model route",
        base_branch: "main",
        files: ["src/add.mjs"]
      });
      const stopped = await f.wait(previouslyRead.id, "failed");
      const recordedBase = repo.git("rev-parse", "HEAD");
      expect(recordedBase).not.toBe(repo.baseSha);
      expect(stopped.base_sha).toBe(recordedBase);
      repo.git("commit", "--allow-empty", "-qm", "move branch after preparation");
      expect((await f.call(`/${previouslyRead.id}/reopen`, {})).id).toBe(previouslyRead.id);
      const resumed = await f.wait(previouslyRead.id, "failed");
      expect(resumed.error).toBe("GITHUB_BASE_CHANGED");
      expect(resumed.base_sha).toBe(recordedBase);
      expect(resumed.model_run_ids ?? []).toHaveLength(0);
      expect(f.prompts).toHaveLength(0);
    } finally {
      await f.close();
      f.database.close();
    }
  });

  it("runs task → exact diff → failed check → fix → recheck → confirmed draft PR", async () => {
    const repo = await createTestRepository();
    const { baseSha, git } = repo;
    // The test expectation stays fixed while repairing an off-by-one proposal.
    const goodTest = sources["src/add.test.mjs"]!;
    const isolationAssertion =
      "assert.throws(() => readFileSync('../outside-workspace.txt'), error => ['ERR_ACCESS_DENIED', 'ENOENT'].includes(error.code));\n";
    const goodAdd = sources["src/add.mjs"]!.replace("a - b", "a + b");
    const originalAdd = sources["src/add.mjs"]!;
    const brokenAdd = originalAdd.replace("a - b", "a + b + 1");
    const brokenTest =
      "import { readFileSync } from 'node:fs';\n" +
      goodTest +
      "assert.equal(add(-2, 1), -1);\n" +
      isolationAssertion;
    const correctedTest = browserFixture
      ? brokenTest + "// Reviewed in the Koscode editor.\n"
      : brokenTest;
    let checks = 0;
    const localRunner = nodeFixtureRunner(
      ["src/add.mjs", "src/add.test.mjs"],
      "src/add.test.mjs",
      () => {
        checks++;
      }
    );
    const image = process.env.KOSCODE_WORKBENCH_OCI_IMAGE;
    const executable = process.env.CODE_AGENT_TEST_EXECUTABLE;
    const runner = image
      ? createCodeAgentWorkspaceRunner({
          runtime: "docker",
          image,
          ...(executable ? { executable } : {}),
          limits: { timeoutMs: 30_000 }
        })
      : localRunner;
    const token = "fixture-koscode-executor-token".repeat(2);
    const sidecar = createCodeAgentExecutorServer({ token, runner });
    await new Promise<void>((ready) => sidecar.server.listen(0, "127.0.0.1", ready));
    const address = sidecar.server.address();
    assert(address && typeof address !== "string");
    const proposalDiff = renderCodeAgentUnifiedDiff([
      { path: "src/add.mjs", before: originalAdd, content: brokenAdd },
      { path: "src/add.test.mjs", before: goodTest, content: brokenTest },
      ...(browserFixture
        ? [{ path: "draft-note.md", before: null, content: "# Deliberately declined\n" }]
        : [])
    ]);
    const f = await harness(
      repo,
      createCodeAgentHttpExecutor({
        url: `http://127.0.0.1:${address.port}`,
        token,
        pollMs: 5
      }),
      proposalDiff,
      "pr",
      { path: "src/add.mjs", old_text: brokenAdd, new_text: goodAdd }
    );
    try {
      if (browserFixture) {
        const fixture = await f.listen();
        const code = await new Promise<number | null>((resolve, reject) => {
          // Invoke the web workspace's own CLI without a shell or a Windows .cmd shim.
          const web = new URL("../../web/", import.meta.url);
          const cli = createRequire(new URL("package.json", web)).resolve("@playwright/test/cli");
          const child = spawn(
            process.execPath,
            [
              cli,
              "test",
              "-c",
              "playwright.code-agent.config.ts",
              "-g",
              "replays the real temporary Git fixture from Koscode"
            ],
            {
              cwd: fileURLToPath(web),
              stdio: "inherit",
              env: { ...process.env, KOSCODE_UI_FIXTURE: fixture, KOSCODE_UI_PROJECT: f.project }
            }
          );
          child.on("error", reject);
          child.on("exit", resolve);
        });
        expect(code).toBe(0);
        const [run] = f.list();
        expect(run?.status).toBe("published");
        const [pull] = f.writtenPulls;
        expect(f.writtenPulls).toHaveLength(1);
        const head = pull!.head.sha;
        expect(git("rev-parse", head + "^")).toBe(baseSha);
        expect(run?.expected_base_sha).toBe(baseSha);
        expect(git("diff", "--name-only", baseSha, head).split("\n")).toEqual([
          "src/add.mjs",
          "src/add.test.mjs"
        ]);
        expect(repo.command(["show", `${head}:src/add.mjs`])).toBe(goodAdd);
        expect(repo.command(["show", `${head}:src/add.test.mjs`])).toBe(correctedTest);
        expect(repo.command(["show", `${head}:README.md`])).toBe(sources["README.md"]);
        const writes = f.githubCalls.filter(({ method }) => method === "POST");
        expect(writes.map(({ path }) => path)).toEqual([
          "/git/trees",
          "/git/commits",
          "/git/refs",
          "/pulls"
        ]);
        expect(run?.check_attempts?.map(({ exitCode }) => exitCode)).toEqual([1, 0]);
        const report = process.env.KOSCODE_FIXTURE_REPORT;
        if (report)
          await writeFile(
            report,
            JSON.stringify(
              {
                source: image
                  ? "Chromium, local Git, isolated OCI"
                  : "Chromium, local Git, isolated Node fixture",
                base_sha: baseSha,
                run_id: run!.id,
                expected_base_sha: run!.expected_base_sha,
                declined_file: "draft-note.md",
                manual_review_file: "src/add.test.mjs",
                read_files: run!.snapshot.map(({ path, content }) => ({
                  path,
                  blob: git("rev-parse", `${baseSha}:${path}`),
                  sha256: createHash("sha256").update(content).digest("hex")
                })),
                attempts: run!.check_attempts,
                git_head: head,
                git_diff: repo.command(["diff", "--binary", baseSha, head]),
                git_bytes: Object.fromEntries(
                  ["src/add.mjs", "src/add.test.mjs", "README.md"].map((path) => [
                    path,
                    repo.command(["show", `${head}:${path}`])
                  ])
                ),
                draft_pr_count: f.writtenPulls.length,
                draft_pr_url: pull!.html_url,
                write_requests: writes,
                adapter_journal: f.githubCalls
              },
              null,
              2
            ) + "\n"
          );
        return;
      }
      const body = "add(2, 3) must return five. Keep the negative operand case.";
      const issue = {
        repository,
        number: 7,
        title: "Incorrect result for addition",
        body,
        source_body_chars: body.length,
        source_updated_at: "2026-12-01T10:00:00Z",
        truncated: false,
        truncation_approved: false
      };
      const beforeDenied = f.githubCalls.length;
      const denied = await f.call(
        "",
        {
          task: "Do not admit a private path",
          base_branch: "main",
          files: [".env"]
        },
        400
      );
      expect(denied).toEqual({ error: { code: "INVALID_INPUT" } });
      expect(f.githubCalls).toHaveLength(beforeDenied);
      expect(f.prompts).toHaveLength(0);
      const imported = await f.call("", {
        client_request_id: randomUUID(),
        task: "Fix add() and its failing test, then confirm the draft PR",
        base_branch: "main",
        files: ["src/add.mjs", "src/add.test.mjs"],
        issue_context: issue
      });
      const opened = await f.wait(imported.id, "proposed");
      expect(opened.base_sha).toBe(baseSha);
      expect(imported.editor_scope).toMatch(/^[a-f0-9]{64}$/u);
      const restored = await f.view(imported.id);
      expect(restored.editor_scope).toBe(imported.editor_scope);
      expect(restored).not.toHaveProperty("owner_id");
      expect(restored).not.toHaveProperty("actor_id");
      expect(opened.issue_context).toEqual(issue);
      expect(opened.snapshot.map(({ path }) => path).sort()).toEqual([
        "src/add.mjs",
        "src/add.test.mjs"
      ]);
      expect(f.prompts).toHaveLength(1);
      expect(f.prompts[0]).toMatchObject({
        commit: baseSha,
        untrusted_github_issue_context: issue
      });
      expect(JSON.stringify(f.prompts)).not.toContain("SYNTHETIC_PRIVATE_VALUE");
      expect(
        f.githubCalls
          .filter(({ path }) => path.startsWith("/git/blobs/"))
          .map(({ path }) => path.split("/").at(-1))
          .sort()
      ).toEqual(opened.snapshot.map(({ path }) => git("rev-parse", `${baseSha}:${path}`)).sort());
      const reviewed = await f.call(`/${imported.id}/review`, {
        proposal_hash: f.get(imported.id).proposal_hash,
        expected_review_hash: null,
        files: [
          { path: "src/add.mjs", content: brokenAdd },
          { path: "src/add.test.mjs", content: brokenTest }
        ]
      });
      await f.call(`/${imported.id}/check`, {
        review_hash: reviewed.draft!.plan.review_hash,
        check: "node-test",
        approve: true
      });
      const failed = await f.wait(imported.id, "checked");
      expect(failed.check?.status).toBe("failed");
      expect(failed.check?.exitCode).toBe(1);
      expect(failed.check?.stdout).toContain("baseline sum must be five");
      expect(failed.check?.stderr).toBeDefined();
      expect(failed.check?.journal).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            detail:
              "node --permission --allow-fs-read=. --test --test-isolation=none src/add.test.mjs"
          })
        ])
      );
      expect(failed.publication_token).toBeUndefined();
      // The view carries the exact diff and never leaks raw model output.
      const failedView = await f.view(imported.id);
      expect(failedView.output_checkpoint).toBeUndefined();
      expect(failedView.proposal_diff).toBeTruthy();
      await f.call(`/${imported.id}/repair-v2`, {
        review_hash: reviewed.draft!.plan.review_hash,
        expected_run_version: failed.version,
        client_request_id: randomUUID(),
        approve: true
      });
      const freshProposal = await f.wait(imported.id, "proposed");
      expect(f.prompts).toHaveLength(2);
      expect(f.prompts[1]).toMatchObject({
        untrusted_execution_feedback: { check: "node-test", exitCode: 1 }
      });
      expect(freshProposal.proposal_hash).not.toBe(opened.proposal_hash);
      const passedReview = await f.call(`/${imported.id}/review`, {
        proposal_hash: freshProposal.proposal_hash,
        expected_review_hash: null,
        files: [
          { path: "src/add.mjs", content: goodAdd },
          { path: "src/add.test.mjs", content: correctedTest }
        ]
      });
      const passed = await f.wait(imported.id, "checked");
      expect(passed.check?.status).toBe("passed");
      expect(passed.check?.exitCode).toBe(0);
      expect(passed.publication_token).toBeTruthy();
      expect(passed.check?.snapshotDigest).not.toBe(failed.check?.snapshotDigest);
      const attemptsBeforePublish = (await f.view(imported.id)).check_attempts;
      expect(attemptsBeforePublish).toMatchObject([
        {
          base_sha: baseSha,
          review_hash: reviewed.draft!.plan.review_hash,
          check_type: "node-test",
          snapshotDigest: failed.check!.snapshotDigest,
          status: "failed",
          exitCode: 1
        },
        {
          base_sha: baseSha,
          review_hash: passedReview.draft!.plan.review_hash,
          check_type: "node-test",
          snapshotDigest: passed.check!.snapshotDigest,
          status: "passed",
          exitCode: 0
        }
      ]);
      expect(passed.base_sha).toBe(baseSha);
      expect(checks).toBe(2);
      // Confirmation creates one draft PR; a repeated confirmation must not
      // write to GitHub again.
      const approval = {
        review_hash: passedReview.draft!.plan.review_hash,
        publication_token: passed.publication_token,
        check: "node-test",
        approve: true
      };
      const beforeWrongCommand = f.githubCalls.length;
      expect(
        await f.call(`/${imported.id}/publish`, { ...approval, check: "syntax" }, 409)
      ).toEqual({
        error: { code: "CHECK_COMMAND_CHANGED" }
      });
      expect(f.githubCalls).toHaveLength(beforeWrongCommand);
      expect((await f.call(`/${imported.id}/publish`, approval)).status).toBe("uncertain");
      expect(f.writtenPulls).toHaveLength(1);
      const foreign = await f.foreign(imported.id);
      expect(foreign.statusCode).toBe(404);
      expect(foreign.json()).toEqual({ error: { code: "PROJECT_NOT_FOUND" } });
      const writes = f.githubCalls.filter((call) => call.method === "POST");
      await f.reopen();
      expect((await f.call(`/${imported.id}/publish`, approval)).status).toBe("published");
      const reconciliation = f.githubCalls.at(-1);
      expect(reconciliation).toEqual({ method: "GET", path: "/pulls" });
      expect(f.githubCalls.filter((call) => call.method === "POST")).toEqual(writes);
      const published = await f.wait(imported.id, "published");
      expect(published.draft_id).toBeTruthy();
      const publishedView = await f.view(imported.id);
      expect(publishedView.status).toBe("published");
      expect(publishedView.check_attempts).toEqual(attemptsBeforePublish);
      expect(publishedView.context_files).toEqual(
        opened.snapshot.map(({ path, content }) => ({
          path,
          size_bytes: Buffer.byteLength(content),
          sha256: createHash("sha256")
            .update(repo.command(["show", `${baseSha}:${path}`]))
            .digest("hex")
        }))
      );
      const draft = publishedView.draft as {
        status: string;
        pr_url: string;
        plan: { files: Array<{ path: string; content: string; before: string; mode: string }> };
      };
      expect(draft).toBeTruthy();
      expect(draft.status).toBe("published");
      expect(draft.pr_url).toBe(`https://github.com/${repository}/pull/1`);
      const head = f.writtenPulls[0]!.head.sha;
      expect(git("rev-parse", head + "^")).toBe(baseSha);
      expect(git("diff", "--name-only", baseSha, head)).toBe("src/add.mjs\nsrc/add.test.mjs");
      expect(repo.command(["show", `${head}:src/add.mjs`])).toBe(goodAdd);
      expect(repo.command(["show", `${head}:src/add.test.mjs`])).toBe(correctedTest);
      expect(git("rev-parse", "main")).toBe(baseSha);
      expect(git("status", "--porcelain")).toBe("");
      expect(draft.plan.files).toEqual([
        {
          path: "src/add.mjs",
          content: goodAdd,
          before: sources["src/add.mjs"]!,
          mode: "100644"
        },
        {
          path: "src/add.test.mjs",
          content: correctedTest,
          before: sources["src/add.test.mjs"]!,
          mode: "100644"
        }
      ]);
      const replayBefore = [...f.githubCalls];
      await f.call(`/${imported.id}/publish`, {
        review_hash: passedReview.draft!.plan.review_hash,
        publication_token: passed.publication_token,
        approve: true
      });
      expect(f.githubCalls.slice(replayBefore.length).every((c) => c.method === "GET")).toBe(true);
      expect(f.get(imported.id).status).toBe("published");
      const second = await f.call("/import-diff", {
        task: "Verify independent task after upstream drift",
        base_branch: "main",
        base_sha: baseSha,
        diff: renderCodeAgentUnifiedDiff([
          { path: "src/add.mjs", before: originalAdd, content: goodAdd },
          { path: "src/add.test.mjs", before: goodTest, content: correctedTest }
        ])
      });
      expect(second.id).not.toBe(imported.id);
      expect(second.issue_context).toBeUndefined();
      const proposed = await f.wait(second.id, "proposed");
      const next = await f.call(`/${second.id}/review`, {
        proposal_hash: proposed.proposal_hash,
        expected_review_hash: null,
        files: [
          { path: "src/add.mjs", content: goodAdd },
          { path: "src/add.test.mjs", content: correctedTest }
        ]
      });
      const secondReview = next.draft!.plan.review_hash;
      await f.call(`/${second.id}/check`, {
        review_hash: secondReview,
        check: "node-test",
        approve: true
      });
      const secondCheck = await f.wait(second.id, "checked");
      expect(secondCheck.check?.exitCode).toBe(0);
      const moved = git(
        "commit-tree",
        repo.baseTree,
        "-p",
        baseSha,
        "-m",
        "Unrelated upstream change"
      );
      git("update-ref", "refs/heads/main", moved, baseSha);
      expect(
        await f.call(
          `/${second.id}/publish`,
          {
            review_hash: secondReview,
            publication_token: secondCheck.publication_token,
            approve: true
          },
          409
        )
      ).toEqual({ error: { code: "GITHUB_BASE_CHANGED" } });
      expect(f.githubCalls.filter((call) => call.method === "POST")).toEqual(writes);
      expect((await f.view(imported.id)).draft).toEqual(draft);

      const report = process.env.KOSCODE_FIXTURE_REPORT;
      if (report) {
        const diff = repo.command(["diff", baseSha, head]);
        const evidence = {
          source: "local git, authenticated executor transport and synthetic GitHub",
          base_sha: baseSha,
          base_branch: opened.base_branch,
          private_path_blocked: ".env",
          foreign_direct_link_http: foreign.statusCode,
          issue,
          read_files: opened.snapshot.map(({ path }) => ({
            path,
            blob: git("rev-parse", `${baseSha}:${path}`)
          })),
          git_head: head,
          diff_sha256: createHash("sha256").update(diff).digest("hex"),
          diff,
          attempts: passed.check_attempts,
          unchanged: {
            path: "README.md",
            blob: git("rev-parse", `${head}:README.md`),
            content: repo.command(["show", `${head}:README.md`])
          },
          checks: [failed.check, passed.check].map((check) => ({
            ...check,
            stdout: check!.stdout.replace(/koscode-checked-snapshot-[a-zA-Z0-9]+/gu, "workspace")
          })),
          draft_pr_count: f.writtenPulls.length,
          publication: f.writtenPulls[0],
          recovered_after_restart: reconciliation,
          reopened: { status: publishedView.status, pr_url: draft.pr_url },
          blocked_after_base_change: moved,
          write_requests: writes
        };
        await writeFile(report, JSON.stringify(evidence, null, 2) + "\n");
      }
    } finally {
      await f.close();
      await sidecar.stop();
      f.database.close();
    }
  }, 180000);

  it.each(["commit", "ref", "pr"] as const)(
    "reconciles an acknowledged Git effect after losing the %s response",
    { timeout: 30_000 },
    async (stage) => {
      const repo = await createTestRepository();
      // This case exercises publication replay independently of the real command test above.
      const f = await harness(
        repo,
        {
          run: ({ files }) =>
            Promise.resolve({
              status: "passed",
              exitCode: 0,
              stdout: "",
              stderr: "",
              truncated: false,
              cleanupVerified: true,
              snapshotDigest: computeCodeAgentSnapshotDigest(files),
              journal: []
            })
        },
        undefined,
        stage
      );
      try {
        const content = sources["src/add.mjs"]!.replace("a - b", "a + b");
        const imported = await f.call("/import-diff", {
          task: "Verify publication recovery",
          base_branch: "main",
          base_sha: repo.baseSha,
          diff: renderCodeAgentUnifiedDiff([
            { path: "src/add.mjs", before: sources["src/add.mjs"]!, content }
          ])
        });
        const proposed = await f.wait(imported.id, "proposed");
        const reviewed = await f.call(`/${imported.id}/review`, {
          proposal_hash: proposed.proposal_hash,
          expected_review_hash: null,
          files: [{ path: "src/add.mjs", content }]
        });
        const review_hash = reviewed.draft!.plan.review_hash;
        await f.call(`/${imported.id}/check`, { review_hash, check: "syntax", approve: true });
        const checked = await f.wait(imported.id, "checked");
        const path = `/${imported.id}/publish`;
        const approval = {
          review_hash,
          publication_token: checked.publication_token,
          check: "syntax",
          approve: true
        };
        expect((await f.call(path, approval)).status).toBe("uncertain");
        expect(f.get(imported.id).publication?.stage).toBe(stage + "-pending");
        const before = f.githubCalls.filter(({ method }) => method === "POST");
        await f.reopen();
        if (stage === "pr") {
          const pr = f.writtenPulls[0]!;
          const original = pr.body;
          pr.body = "same branch name, unrelated publication";
          expect(await f.call(`/${imported.id}/reconcile`, {}, 409)).toEqual({
            error: { code: "GITHUB_CONFLICT" }
          });
          expect(f.githubCalls.filter(({ method }) => method === "POST")).toEqual(before);
          pr.body = original;
        }
        const reconciled = await f.call(`/${imported.id}/reconcile`, {});
        expect(f.githubCalls.filter(({ method }) => method === "POST")).toEqual(before);
        expect(reconciled.status).toBe(stage === "pr" ? "published" : "uncertain");
        if (stage === "ref") {
          const branch = "refs/heads/" + reviewed.draft!.plan.branch;
          const previous = repo.git("rev-parse", branch);
          repo.git("update-ref", branch, repo.baseSha, previous);
          expect(await f.call(path, approval, 409)).toEqual({ error: { code: "GITHUB_CONFLICT" } });
          expect(f.githubCalls.filter(({ method }) => method === "POST")).toEqual(before);
          repo.git("update-ref", branch, previous, repo.baseSha);
        }
        const results = await Promise.all([f.call(path, approval), f.call(path, approval)]);
        for (const result of results) {
          expect(result.status).toBe("published");
          expect(result.draft?.pr_url).toBe(`https://github.com/${repository}/pull/1`);
        }
        const [pull] = f.writtenPulls;
        expect(f.writtenPulls).toHaveLength(1);
        expect(repo.command(["show", `${pull!.head.sha}:src/add.mjs`])).toBe(content);
        expect(repo.git("rev-parse", pull!.head.sha + "^")).toBe(repo.baseSha);
        expect(repo.command(["show", `${pull!.head.sha}:README.md`])).toBe(sources["README.md"]);
        expect(
          f.githubCalls.filter(({ method }) => method === "POST").map(({ path }) => path)
        ).toEqual(["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
        const output = process.env.KOSCODE_PUBLICATION_REPORT_DIR;
        if (output) {
          await mkdir(output, { recursive: true });
          await writeFile(
            join(output, stage + ".json"),
            JSON.stringify(
              {
                lost_after: stage,
                base_sha: repo.baseSha,
                review_hash,
                checkpoint: f.get(imported.id).publication,
                git_head: pull!.head.sha,
                draft_pr_count: f.writtenPulls.length,
                draft_pr_url: pull!.html_url,
                writes_before_reconciliation: before,
                write_count: f.githubCalls.filter(({ method }) => method === "POST").length,
                adapter_journal: f.githubCalls,
                conflict_checked:
                  stage === "ref" ? "branch SHA" : stage === "pr" ? "review marker" : null
              },
              null,
              2
            ) + "\n"
          );
        }
      } finally {
        await f.close();
        f.database.close();
      }
    }
  );

  it(
    "verifies a two-file interface change with a checked exact snapshot",
    { timeout: 30_000 },
    async () => {
      const component = "src/status.mjs";
      const tests = "src/status.test.mjs";
      const before = "export const status = () => '<span>В очереди</span>';\n";
      const beforeTest =
        "import test from 'node:test';\n" +
        "import assert from 'node:assert/strict';\n" +
        "import { status } from './status.mjs';\n" +
        "test('pending status', () => assert.match(status(), /В очереди/));\n";
      const after =
        "export const status = (done = false) => (done\n" +
        "  ? '<span role=\"status\">Готово</span>'\n" +
        "  : '<span role=\"status\">В очереди</span>');\n";
      const afterTest =
        beforeTest +
        "test('completed status label', () => assert.match(status(true), /role=\"status\">Готово/));\n";
      const repo = await createTestRepository({
        ...sources,
        [component]: before,
        [tests]: beforeTest
      });
      const image = process.env.CODE_AGENT_TEST_IMAGE;
      const executable = process.env.CODE_AGENT_TEST_EXECUTABLE;
      const changes = [
        { path: component, before, content: after },
        { path: tests, before: beforeTest, content: afterTest }
      ];
      const fixture = await harness(
        repo,
        image
          ? createCodeAgentWorkspaceRunner({
              runtime: "docker",
              image,
              ...(executable ? { executable } : {}),
              limits: { timeoutMs: 15_000 }
            })
          : nodeFixtureRunner([component, tests], tests),
        renderCodeAgentUnifiedDiff(changes)
      );
      try {
        const run = await fixture.call("", {
          task: "Add completed state with an accessible status label",
          base_branch: "main",
          expected_base_sha: repo.baseSha,
          files: [component, tests]
        });
        const proposed = await fixture.wait(run.id, "proposed");
        const reviewed = await fixture.call(`/${run.id}/review`, {
          proposal_hash: proposed.proposal_hash,
          expected_review_hash: null,
          files: changes.map(({ path, content }) => ({ path, content }))
        });
        await fixture.call(`/${run.id}/check`, {
          review_hash: reviewed.draft!.plan.review_hash,
          check: "node-test",
          approve: true
        });
        const checked = await fixture.wait(run.id, "checked");
        expect(checked.check).toMatchObject({
          check_type: "node-test",
          status: "passed",
          exitCode: 0,
          cleanupVerified: true,
          snapshotDigest: computeCodeAgentSnapshotDigest(changes)
        });
        expect(checked.check?.stdout).toContain("completed status label");
        expect(fixture.githubCalls.every(({ method }) => method === "GET")).toBe(true);
      } finally {
        await fixture.close();
        fixture.database.close();
      }
    }
  );

  it("keeps a normal approved check unavailable when the production executor is unconfigured", async () => {
    const repo = await createTestRepository();
    const f = await harness(repo, configuredCodeAgentExecutor({}));
    try {
      const content = sources["src/add.mjs"]!.replace("a - b", "a + b");
      const imported = await f.call("/import-diff", {
        task: "Verify honest executor status",
        base_branch: "main",
        base_sha: repo.baseSha,
        diff: renderCodeAgentUnifiedDiff([
          { path: "src/add.mjs", before: sources["src/add.mjs"]!, content }
        ])
      });
      const proposed = await f.wait(imported.id, "proposed");
      const reviewed = await f.call(`/${imported.id}/review`, {
        proposal_hash: proposed.proposal_hash,
        expected_review_hash: null,
        files: [{ path: "src/add.mjs", content }]
      });
      await f.call(`/${imported.id}/check`, {
        review_hash: reviewed.draft!.plan.review_hash,
        check: "syntax",
        approve: true
      });
      const checked = await f.wait(imported.id, "checked");
      expect(checked.check).toMatchObject({
        status: "unavailable",
        exitCode: null,
        cleanupVerified: false,
        stderr: "CODE_AGENT_EXECUTOR_UNAVAILABLE"
      });
      expect(checked.publication_token).toBeUndefined();
      expect(f.writtenPulls).toEqual([]);
    } finally {
      await f.close();
      f.database.close();
    }
  });
});
