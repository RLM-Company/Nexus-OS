import type * as nodeFs from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { readGithubToken } from "../src/integrations/custom-connector-isolation.js";
import { GithubIntegration } from "../src/github-integration.js";

const io = vi.hoisted(() => ({
  openSync: vi.fn(),
  closeSync: vi.fn(),
  fstatSync: vi.fn(),
  readFileSync: vi.fn()
}));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof nodeFs>()),
  ...io
}));
const file = "/run/secrets/kosmora_github_token";
const env = {
  GITHUB_PUBLIC_READ: "false",
  GITHUB_TOKEN_FILE: file,
  GITHUB_OWNER_ID: "fixture",
  GITHUB_REPOSITORY: "fixture/sandbox"
};
const value = "synthetic_example_value_only";
function setup(data: string, override = {}) {
  io.openSync.mockReturnValue(10);
  io.readFileSync.mockReturnValue(data);
  io.fstatSync.mockReturnValue({
    isFile: () => true,
    nlink: 1,
    mode: 0o400,
    uid: 0,
    size: Buffer.byteLength(data),
    ...override
  });
}
afterEach(() => {
  vi.resetAllMocks();
});

it("ignores both credentials in public mode and preserves legacy env-only use", () => {
  expect(
    readGithubToken({ ...env, GITHUB_TOKEN: value, GITHUB_PUBLIC_READ: "true" })
  ).toBeUndefined();
  expect(readGithubToken({ GITHUB_TOKEN: value })).toBe(value);
  expect(readGithubToken({})).toBeUndefined();
  expect(io.openSync).not.toHaveBeenCalled();
});
it("requires a single pinned source, explicit private mode, owner and repository", () => {
  for (const entry of [
    { GITHUB_TOKEN: value },
    { GITHUB_TOKEN_FILE: "/wrong" },
    { GITHUB_OWNER_ID: " " },
    { GITHUB_REPOSITORY: "" },
    { GITHUB_REPOSITORY: "owner/.." },
    { GITHUB_PUBLIC_READ: undefined },
    { GITHUB_PUBLIC_READ: "yes" }
  ]) {
    expect(() => readGithubToken({ ...env, ...entry })).toThrow("INVALID_GITHUB_TOKEN_SOURCE");
  }
  expect(io.openSync).not.toHaveBeenCalled();
});
it("rejects unavailable files, excess permissions, aliases and oversized input before reading", () => {
  io.openSync.mockImplementationOnce(() => {
    throw Error("ELOOP");
  });
  expect(() => readGithubToken(env)).toThrow("INVALID_GITHUB_TOKEN_FILE");
  for (const entry of [
    { mode: 0o640 },
    { uid: -1 },
    { nlink: 2 },
    { size: 515 },
    { size: 0 },
    { isFile: () => false }
  ]) {
    setup(value, entry);
    expect(() => readGithubToken(env)).toThrow("INVALID_GITHUB_TOKEN_FILE");
  }
  expect(io.readFileSync).not.toHaveBeenCalled();
  expect(io.closeSync).toHaveBeenCalledTimes(6);
});
it("rejects malformed or changed content without including it in errors", () => {
  for (const data of [
    value + " ",
    value + "\r\n\r\n",
    value + "\nsecond",
    value + "\0",
    "x".repeat(513)
  ]) {
    setup(data);
    expect(() => readGithubToken(env)).toThrow(/^INVALID_GITHUB_TOKEN_FILE$/u);
  }
  setup(value, { size: value.length + 1 });
  expect(() => readGithubToken(env)).toThrow("INVALID_GITHUB_TOKEN_FILE");
});
it("passes the private token only to GitHub and keeps the response free of secrets", async () => {
  for (const end of ["", "\n", "\r\n"]) {
    setup(value + end);
    const token = readGithubToken(env);
    expect(token).toBe(value);
    let seen = false;
    const github = new GithubIntegration({
      token: token!,
      repository: env.GITHUB_REPOSITORY,
      ownerId: env.GITHUB_OWNER_ID,
      fetchImplementation: (url, init) => {
        expect(url).toBe("https://api.github.com/repos/fixture/sandbox");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + value);
        seen = true;
        return Promise.resolve(Response.json({ private: true, default_branch: "main" }));
      }
    });
    const status = await github.status();
    expect(seen).toBe(true);
    expect(status.configured).toBe(true);
    expect(JSON.stringify(status)).not.toContain(value);
  }
  expect(io.openSync).toHaveBeenCalledWith(file, expect.any(Number));
  expect(io.closeSync).toHaveBeenCalledTimes(3);
});
