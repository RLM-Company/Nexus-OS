import { expect, it } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import { ProjectStore, openDatabase, runMigrations } from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { GithubDraftStore, GithubIntegration } from "../src/github-integration.js";
const options = { publicRead: true, ownerId: "local-owner", repository: "RLM-Company/Nexus-OS" };
it("requires explicit public mode, owner and repository", async () => {
  for (const override of [{ publicRead: false }, { ownerId: "" }, { repository: "owner/.." }]) {
    const github = new GithubIntegration({ ...options, ...override });
    expect(github.publicRead).toBe(false);
    await expect(github.branches()).rejects.toThrow("GITHUB_NOT_CONFIGURED");
  }
  expect(new GithubIntegration({ publicRead: true, ownerId: "owner" }).publicRead).toBe(false);
});
it("keeps credentials and draft creation out of public mode", async () => {
  const seen: string[] = [];
  const github = new GithubIntegration({
    ...options,
    token: "must-stay-unused",
    fetchImplementation: (url, init) => {
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      expect(init?.method).toBe("GET");
      seen.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(Response.json({ default_branch: "main", private: false }));
    }
  });
  expect(await github.status()).toMatchObject({
    configured: false,
    read_only: true,
    workspace_scope: null
  });
  await expect(
    github.prepare("x", { base_branch: "main", base_sha: "a".repeat(40), title: "x", files: [] })
  ).rejects.toThrow("GITHUB_NOT_CONFIGURED");
  expect(seen).toEqual(["https://api.github.com/repos/RLM-Company/Nexus-OS"]);
});
it("refuses a private response and preserves upstream limits", async () => {
  for (const [response, code] of [
    [Response.json({ default_branch: "main", private: true }), "GITHUB_ACCESS_DENIED"],
    [new Response(null, { status: 429 }), "GITHUB_RATE_LIMITED"]
  ] as const) {
    await expect(
      new GithubIntegration({
        ...options,
        fetchImplementation: () => Promise.resolve(response)
      }).status()
    ).rejects.toThrow(code);
  }
});
it("enforces the owner boundary on the public repository and hides historical drafts", async () => {
  const database = openDatabase(":memory:");
  await runMigrations(database);
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test" }),
    database,
    projectStore: new ProjectStore(database.sqlite),
    githubDraftStore: new GithubDraftStore(database.sqlite),
    githubIntegration: new GithubIntegration({
      ...options,
      ownerId: "another-owner",
      fetchImplementation: () => Promise.reject(Error("unexpected network"))
    })
  });
  try {
    for (const url of [
      "/api/v1/github/status",
      "/api/v1/github/branches",
      "/api/v1/projects/demo/github-drafts"
    ]) {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(403);
    }
  } finally {
    await app.close();
    database.close();
  }
});
