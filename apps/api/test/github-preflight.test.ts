import { afterEach, expect, it, vi } from "vitest";
import { githubPreflight } from "../src/github-preflight.js";
import { readGithubToken } from "../src/integrations/custom-connector-isolation.js";

vi.mock("../src/integrations/custom-connector-isolation.js", () => ({ readGithubToken: vi.fn() }));
const env = {
  GITHUB_REPOSITORY: "fixture/sandbox",
  GITHUB_OWNER_ID: "test-owner",
  GITHUB_PUBLIC_READ: "false",
  GITHUB_TOKEN_FILE: "/run/secrets/kosmora_github_token"
};
const sha = "a".repeat(40);
const args = ["private", env.GITHUB_OWNER_ID, env.GITHUB_REPOSITORY, sha];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function fixture(
  isPrivate: boolean,
  entries: unknown[] = [{ type: "blob", path: "file.js", sha, mode: "100644" }]
) {
  const calls: string[] = [];
  vi.mocked(readGithubToken).mockReturnValue(
    isPrivate ? "synthetic_example_value_only" : undefined
  );
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).has("authorization")).toBe(isPrivate);
    calls.push(url);
    const responses = [
      { default_branch: "main", private: isPrivate },
      { sha, commit: { tree: { sha } } },
      { tree: entries, truncated: false }
    ];
    return Promise.resolve(Response.json(responses[calls.length - 1]));
  });
  return calls;
}
it("rejects a different owner, repository, mode or invalid SHA before reading the key", async () => {
  const calls = fixture(true);
  for (const change of [
    { GITHUB_OWNER_ID: "other" },
    { GITHUB_REPOSITORY: "fixture/other" },
    { GITHUB_PUBLIC_READ: "true" },
    { GITHUB_TOKEN_FILE: undefined }
  ]) {
    await expect(githubPreflight({ ...env, ...change }, args)).rejects.toThrow();
  }
  await expect(githubPreflight(env, args.slice(0, 3))).rejects.toThrow(
    "INVALID_PREFLIGHT_ARGUMENTS"
  );
  expect(readGithubToken).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});
it.each(["private", "public"])(
  "only performs reads for %s and never claims write access",
  async (mode) => {
    const calls = fixture(mode === "private");
    const result = await githubPreflight(
      { ...env, GITHUB_PUBLIC_READ: String(mode === "public") },
      [mode, ...args.slice(1)]
    );
    expect(result).toEqual({ mode, sha, read: "verified", publication: "untested" });
    expect(calls).toEqual(
      ["", "/commits/main", "/git/trees/" + sha + "?recursive=1"].map(
        (p) => "https://api.github.com/repos/fixture/sandbox" + p
      )
    );
  }
);
it("blocks a changed default head and incomplete tree", async () => {
  fixture(true);
  await expect(githubPreflight(env, [...args.slice(0, 3), "b".repeat(40)])).rejects.toThrow(
    "GITHUB_BASE_CHANGED"
  );
  fixture(true, []);
  await expect(githubPreflight(env, args)).rejects.toThrow("GITHUB_INCOMPLETE_TREE");
});
it("refuses unexpected visibility without fetching contents", async () => {
  vi.mocked(readGithubToken).mockReturnValue("synthetic_example_value_only");
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ private: false, default_branch: "main" }));
  vi.stubGlobal("fetch", fetcher);
  await expect(githubPreflight(env, args)).rejects.toThrow("GITHUB_MODE_MISMATCH");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
