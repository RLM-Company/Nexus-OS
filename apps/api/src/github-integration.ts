import { GithubIssuesClient } from "./github-issues-client.js";
import { randomUUID, createHash, createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export class GithubIntegrationError extends Error {
  constructor(
    readonly code:
      | "GITHUB_UNAVAILABLE"
      | "GITHUB_NOT_CONFIGURED"
      | "GITHUB_OBJECT_NOT_FOUND"
      | "GITHUB_INVALID_FILE"
      | "GITHUB_BASE_CHANGED"
      | "GITHUB_CONFLICT"
      | "GITHUB_ACCESS_DENIED"
      | "GITHUB_RATE_LIMITED"
  ) {
    super(code);
  }
}
export interface GithubFileChange {
  path: string;
  content: string;
}
export interface GithubReadScope {
  signal?: AbortSignal;
  allowed?: () => boolean;
}
const assertReadScope = (scope?: GithubReadScope) => {
  if (scope?.signal?.aborted || scope?.allowed?.() === false)
    throw new GithubIntegrationError("GITHUB_CONFLICT");
};
interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  sha: string;
  size?: number;
}
interface ChangePlan {
  repository: string;
  workspace_scope: string;
  base_branch: string;
  base_sha: string;
  base_tree: string;
  branch: string;
  title: string;
  files: Array<GithubFileChange & { before: string | null; mode: string }>;
  review_hash: string;
}
export interface GithubDraft {
  id: string;
  project_id: string;
  status: "review" | "publishing" | "published" | "uncertain";
  plan: ChangePlan;
  pr_url: string | null;
  published_sha: string | null;
  created_at: string;
}
export interface GithubPublicationCheckpoint {
  stage:
    | "tree-pending"
    | "commit-ready"
    | "commit-pending"
    | "ref-ready"
    | "ref-pending"
    | "pr-ready"
    | "pr-pending";
  date: string;
  tree?: string;
  commit?: string;
}

const publicationIdentity = { name: "Kosmora", email: "kosmora@users.noreply.github.com" };
function gitObjectHash(type: "blob" | "commit", content: string) {
  return createHash("sha1")
    .update(`${type} ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest("hex");
}
function publicationCommit(plan: ChangePlan, tree: string, date: string) {
  const identity = { ...publicationIdentity, date };
  const time = Math.floor(Date.parse(date) / 1000);
  const author = `${identity.name} <${identity.email}> ${time} +0000`;
  const message = plan.title + "\n\nKosmora-Review: " + plan.review_hash;
  const raw = `tree ${tree}\nparent ${plan.base_sha}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`;
  return {
    sha: gitObjectHash("commit", raw),
    body: { message, tree, parents: [plan.base_sha], author: identity, committer: identity }
  };
}
const publicationMarker = (plan: ChangePlan) => "Kosmora-Review: " + plan.review_hash;
interface PublicationPull {
  html_url: string;
  body?: string;
  draft: boolean;
  head: { sha: string; ref: string; repo?: { full_name: string } };
  base: { ref: string; repo?: { full_name: string } };
}
const validPath = (path: string): boolean => {
  const parts = path.split("/");
  return (
    path.length > 0 &&
    path.length <= 240 &&
    !path.includes("\\") &&
    parts.every(
      (part) =>
        /^[\p{L}\p{N}._ -]+$/u.test(part) &&
        part !== "." &&
        part !== ".." &&
        !/^\.git$|^\.env(?:\.|$)|secret|credential|\.pem$|\.key$/i.test(part)
    ) &&
    !path.toLowerCase().startsWith(".github/")
  );
};
const text = (bytes: Uint8Array): string => {
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (content.includes("\0")) throw new Error("binary");
    return content;
  } catch {
    throw new GithubIntegrationError("GITHUB_INVALID_FILE");
  }
};
const sha = (value: string): string => {
  if (!/^[a-f0-9]{40}$/.test(value)) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
  return value;
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isSha = (value: unknown): boolean =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
// Treat malformed successful responses as unavailable, including after a write.
const validResponse = (path: string, body: unknown, value: unknown): boolean => {
  if (path === "")
    return (
      record(value) &&
      typeof value.default_branch === "string" &&
      value.default_branch.length > 0 &&
      typeof value.private === "boolean" &&
      (value.permissions === undefined ||
        (record(value.permissions) &&
          Object.values(value.permissions).every((permission) => typeof permission === "boolean")))
    );
  if (/^\/actions\/runs\/[1-9]\d*$/.test(path)) {
    return (
      record(value) &&
      Number.isSafeInteger(value.id) &&
      typeof value.name === "string" &&
      isSha(value.head_sha) &&
      typeof value.status === "string" &&
      ["queued", "in_progress", "completed", "waiting", "requested", "pending"].includes(
        value.status
      ) &&
      (value.conclusion === null || typeof value.conclusion === "string") &&
      typeof value.updated_at === "string" &&
      Number.isFinite(Date.parse(value.updated_at))
    );
  }
  if (path.startsWith("/branches?"))
    return (
      Array.isArray(value) &&
      value.every(
        (item: unknown) =>
          record(item) &&
          typeof item.name === "string" &&
          record(item.commit) &&
          isSha(item.commit.sha)
      )
    );
  if (path.startsWith("/pulls?") && body === undefined)
    return (
      Array.isArray(value) &&
      value.every(
        (item: unknown) =>
          record(item) &&
          typeof item.html_url === "string" &&
          record(item.head) &&
          isSha(item.head.sha) &&
          record(item.base) &&
          typeof item.base.ref === "string"
      )
    );
  if (!record(value)) return false;
  if (path.startsWith("/commits/"))
    return (
      isSha(value.sha) &&
      record(value.commit) &&
      record(value.commit.tree) &&
      isSha(value.commit.tree.sha)
    );
  if (path.startsWith("/git/trees/"))
    return (
      typeof value.truncated === "boolean" &&
      Array.isArray(value.tree) &&
      value.tree.every(
        (item: unknown) =>
          record(item) &&
          typeof item.path === "string" &&
          typeof item.type === "string" &&
          typeof item.mode === "string" &&
          isSha(item.sha)
      )
    );
  if (path.startsWith("/git/blobs/"))
    return (
      typeof value.content === "string" &&
      value.encoding === "base64" &&
      typeof value.size === "number" &&
      Number.isSafeInteger(value.size) &&
      value.size >= 0
    );
  if (path.startsWith("/git/ref/") || path === "/git/refs")
    return (
      typeof value.ref === "string" &&
      record(value.object) &&
      value.object.type === "commit" &&
      isSha(value.object.sha)
    );
  if (path.startsWith("/git/commits/"))
    return (
      isSha(value.sha) &&
      record(value.tree) &&
      isSha(value.tree.sha) &&
      Array.isArray(value.parents) &&
      value.parents.every((parent: unknown) => record(parent) && isSha(parent.sha))
    );
  if (path === "/git/trees" || path === "/git/commits") return isSha(value.sha);
  if (path === "/pulls") return typeof value.html_url === "string";
  return false;
};

export class GithubIntegration {
  readonly repository: string;
  readonly ownerId: string;
  readonly #token: string;
  readonly publicRead: boolean;
  readonly #fetch: typeof fetch;
  readonly issues: GithubIssuesClient;
  constructor(
    options: {
      publicRead?: boolean;
      token?: string;
      repository?: string;
      ownerId?: string;
      fetchImplementation?: typeof fetch;
    } = {}
  ) {
    this.repository = options.repository ?? "RLM-Company/Nexus-OS";
    this.ownerId = options.ownerId ?? "local-owner";
    if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(this.repository))
      throw new Error("Invalid configured GitHub repository");
    this.#token = options.publicRead ? "" : (options.token?.trim() ?? "");
    this.publicRead =
      options.publicRead === true &&
      !!options.repository &&
      !!options.ownerId?.trim() &&
      !this.#token &&
      ![".", ".."].includes(this.repository.split("/")[1] ?? "");
    this.#fetch = options.fetchImplementation ?? fetch;
    this.issues = new GithubIssuesClient({
      repository: this.repository,
      configured: this.configured || this.publicRead,
      fetchImplementation: (url, init) =>
        this.#fetch(url, {
          ...init,
          headers: {
            ...this.#authHeaders(),
            accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28"
          }
        })
    });
  }
  #authHeaders(): Record<string, string> {
    return this.configured ? { authorization: "Bearer " + this.#token } : {};
  }
  get configured(): boolean {
    return this.#token.length > 0 && this.ownerId.length > 0;
  }
  async #request<T>(
    path: string,
    body?: unknown,
    scope?: GithubReadScope,
    lookup = false
  ): Promise<T> {
    if (!this.configured && (!this.publicRead || body !== undefined))
      throw new GithubIntegrationError("GITHUB_NOT_CONFIGURED");
    try {
      assertReadScope(scope);
      const response = await this.#fetch(`https://api.github.com/repos/${this.repository}${path}`, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        headers: {
          ...this.#authHeaders(),
          accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "content-type": "application/json"
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([
          AbortSignal.timeout(15_000),
          ...(scope?.signal ? [scope.signal] : [])
        ])
      });
      if (lookup && response.status === 404)
        throw new GithubIntegrationError("GITHUB_OBJECT_NOT_FOUND");
      if (response.status === 401 || response.status === 403) {
        throw new GithubIntegrationError(
          response.headers.get("x-ratelimit-remaining") === "0" ||
            response.headers.has("retry-after")
            ? "GITHUB_RATE_LIMITED"
            : "GITHUB_ACCESS_DENIED"
        );
      }
      if (response.status === 429) throw new GithubIntegrationError("GITHUB_RATE_LIMITED");
      if (!response.ok || !response.body) throw new Error("GitHub unavailable");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          if (scope?.signal?.aborted || scope?.allowed?.() === false) {
            await reader.cancel();
            throw new GithubIntegrationError("GITHUB_CONFLICT");
          }
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 8_000_000) {
            await reader.cancel();
            throw new Error("Response too large");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!validResponse(path, body, result)) throw new Error("Invalid GitHub response");
      assertReadScope(scope);
      return result as T;
    } catch (error) {
      if (error instanceof GithubIntegrationError) throw error;
      throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    }
  }
  async status(scope?: GithubReadScope) {
    if (!this.configured && !this.publicRead)
      return {
        configured: false,
        repository: this.repository,
        default_branch: null,
        workspace_scope: null
      };
    const repository = await this.#request<{
      default_branch: string;
      private: boolean;
      permissions?: Record<string, boolean>;
    }>("", undefined, scope);
    if (this.publicRead) {
      if (repository.private !== false || !repository.default_branch)
        throw new GithubIntegrationError("GITHUB_ACCESS_DENIED");
      return {
        configured: false,
        read_only: true,
        repository: this.repository,
        default_branch: repository.default_branch,
        private: false,
        workspace_scope: null
      };
    }
    return {
      configured: true,
      repository: this.repository,
      default_branch: repository.default_branch,
      private: repository.private,
      // Opaque browser binding; never expose the token or use this as authentication.
      workspace_scope: createHmac("sha256", this.#token)
        .update(
          JSON.stringify([
            "github-workspace-v1",
            this.ownerId,
            this.repository,
            ["pull", "push", "admin", "maintain", "triage"].map(
              (key) => repository.permissions?.[key] ?? null
            )
          ])
        )
        .digest("hex")
    };
  }
  /** Read an exact run in the configured repository; no external URL or mutation. */
  async workflowRun(id: number, scope?: GithubReadScope) {
    if (!Number.isSafeInteger(id) || id < 1)
      throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const run = await this.#request<{
      id: number;
      name: string;
      head_sha: string;
      status: string;
      conclusion: string | null;
      updated_at: string;
    }>(`/actions/runs/${id}`, undefined, scope, true);
    if (run.id !== id) throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    return {
      id: run.id,
      name: run.name.slice(0, 160),
      head_sha: run.head_sha,
      status: run.status,
      conclusion: run.conclusion,
      updated_at: run.updated_at,
      repository: this.repository,
      url: `https://github.com/${this.repository}/actions/runs/${id}`
    };
  }
  async branches(page = 1) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const result = await this.#request<Array<{ name: string; commit: { sha: string } }>>(
      `/branches?per_page=100&page=${page}`
    );
    return {
      items: result.map((item) => ({ name: item.name, sha: item.commit.sha })),
      page,
      next_page: result.length === 100 && page < 1000 ? page + 1 : null,
      limited: result.length === 100 && page === 1000
    };
  }
  async tree(ref: string, scope?: GithubReadScope) {
    if (!ref || ref.length > 240) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const readScope = {
      ...scope,
      signal: AbortSignal.any([
        AbortSignal.timeout(30_000),
        ...(scope?.signal ? [scope.signal] : [])
      ])
    };
    const commit = await this.#request<{ sha: string; commit: { tree: { sha: string } } }>(
      `/commits/${encodeURIComponent(ref)}`,
      undefined,
      readScope
    );
    const root = sha(commit.commit.tree.sha);
    const result = await this.#request<{ tree: TreeEntry[]; truncated: boolean }>(
      `/git/trees/${root}?recursive=1`,
      undefined,
      readScope
    );
    const original = {
      sha: sha(commit.sha),
      tree_sha: root,
      items: result.tree,
      truncated: result.truncated
    };
    if (!result.truncated) return original;
    // Reconstruct complete coverage from immutable tree objects, never from a partial
    // recursive result. Limits include expanded prefixes and repeated shared subtrees.
    const pending = [{ sha: root, prefix: "", ancestors: [root] }];
    const items: TreeEntry[] = [];
    const paths = new Set<string>();
    let bytes = 2;
    for (let index = 0; index < pending.length; index++) {
      if (index >= 128) return original;
      const node = pending[index]!;
      const part = await this.#request<{ sha?: string; tree: TreeEntry[]; truncated: boolean }>(
        `/git/trees/${node.sha}`,
        undefined,
        readScope
      );
      if (part.truncated) return original;
      if (part.sha !== node.sha) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
      for (const entry of part.tree) {
        if (
          !entry.path ||
          entry.path === "." ||
          entry.path === ".." ||
          entry.path.includes("/") ||
          entry.path.includes("\0")
        )
          throw new GithubIntegrationError("GITHUB_INVALID_FILE");
        const item = { ...entry, path: node.prefix + entry.path };
        if (paths.has(item.path)) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
        paths.add(item.path);
        bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
        if (items.length >= 100_000 || bytes > 8_000_000) return original;
        items.push(item);
        if (entry.type === "tree") {
          if (entry.mode !== "040000" || node.ancestors.includes(entry.sha))
            throw new GithubIntegrationError("GITHUB_INVALID_FILE");
          pending.push({
            sha: entry.sha,
            prefix: item.path + "/",
            ancestors: [...node.ancestors, entry.sha]
          });
        }
      }
    }
    return { ...original, items, truncated: false };
  }
  async file(blobSha: string, scope?: GithubReadScope) {
    const blob = await this.#request<{ content: string; encoding: string; size: number }>(
      `/git/blobs/${sha(blobSha)}`,
      undefined,
      scope
    );
    if (blob.encoding !== "base64" || blob.size > 50_000 || blob.content.length > 70_000)
      throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const bytes = Buffer.from(blob.content, "base64");
    if (
      bytes.length > 50_000 ||
      bytes.length !== blob.size ||
      bytes.toString("base64") !== blob.content.replace(/[\r\n]/g, "")
    )
      throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    return { sha: blobSha, content: text(bytes) };
  }
  async prepare(
    id: string,
    input: {
      base_branch: string;
      base_sha: string;
      title: string;
      files: GithubFileChange[];
      workspace_scope?: string;
      read_scope?: GithubReadScope;
    }
  ): Promise<ChangePlan> {
    if (!this.configured) throw new GithubIntegrationError("GITHUB_NOT_CONFIGURED");
    if (
      !input.title.trim() ||
      input.title.length > 160 ||
      input.files.length < 1 ||
      input.files.length > 8 ||
      new Set(input.files.map((file) => file.path)).size !== input.files.length ||
      input.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) > 160_000
    )
      throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    for (const file of input.files) {
      if (
        !validPath(file.path) ||
        Buffer.byteLength(file.content) > 50_000 ||
        file.content.includes("\0") ||
        file.content.includes(this.#token) ||
        /github_pat_|ghp_|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(file.content)
      )
        throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    }
    const context = await this.status(input.read_scope);
    if (input.workspace_scope && input.workspace_scope !== context.workspace_scope)
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    const tree = await this.#branchTree(input.base_branch, input.read_scope);
    if (tree.sha !== input.base_sha) throw new GithubIntegrationError("GITHUB_BASE_CHANGED");
    if (tree.truncated) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const files: ChangePlan["files"] = [];
    for (const file of input.files) {
      const entry = tree.items.find((item) => item.path === file.path);
      const parts = file.path.split("/");
      for (let index = 1; index < parts.length; index++) {
        const parent = tree.items.find((item) => item.path === parts.slice(0, index).join("/"));
        if (parent && parent.type !== "tree")
          throw new GithubIntegrationError("GITHUB_INVALID_FILE");
      }
      if (entry && (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)))
        throw new GithubIntegrationError("GITHUB_INVALID_FILE");
      const before = entry ? (await this.file(entry.sha, input.read_scope)).content : null;
      if (before === file.content) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
      files.push({ ...file, before, mode: entry?.mode ?? "100644" });
    }
    const plan = {
      repository: this.repository,
      workspace_scope: context.workspace_scope!,
      base_branch: input.base_branch,
      base_sha: input.base_sha,
      base_tree: tree.tree_sha,
      branch: `kosmora/change-${id}`,
      title: input.title.trim(),
      files
    };
    return {
      ...plan,
      review_hash: createHash("sha256").update(JSON.stringify(plan)).digest("hex")
    };
  }
  async publish(
    plan: ChangePlan,
    allowed: () => boolean,
    onCommit: (sha: string) => void,
    onWrite: () => void = () => {}
  ): Promise<string> {
    if (this.publicRead) throw new GithubIntegrationError("GITHUB_ACCESS_DENIED");
    if (plan.repository !== this.repository) throw new GithubIntegrationError("GITHUB_CONFLICT");
    if (
      plan.workspace_scope &&
      plan.workspace_scope !== (await this.status({ allowed })).workspace_scope
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    const head = await this.#branchTree(plan.base_branch, { allowed });
    if (head.sha !== plan.base_sha) throw new GithubIntegrationError("GITHUB_BASE_CHANGED");
    const write = async <T>(path: string, body: unknown): Promise<T> => {
      if (!allowed()) throw new GithubIntegrationError("GITHUB_CONFLICT");
      onWrite();
      return this.#request<T>(path, body);
    };
    const tree = await write<{ sha: string }>("/git/trees", {
      base_tree: plan.base_tree,
      tree: plan.files.map(({ path, content, mode }) => ({ path, content, mode, type: "blob" }))
    });
    const commit = await write<{ sha: string }>("/git/commits", {
      message: plan.title,
      tree: sha(tree.sha),
      parents: [plan.base_sha]
    });
    onCommit(sha(commit.sha));
    const ref = await write<{ ref: string; object: { sha: string } }>("/git/refs", {
      ref: `refs/heads/${plan.branch}`,
      sha: sha(commit.sha)
    });
    if (ref.ref !== `refs/heads/${plan.branch}` || ref.object?.sha !== commit.sha)
      throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    const pr = await write<{
      html_url: string;
      draft: boolean;
      head: { sha: string; ref: string };
      base: { ref: string };
    }>("/pulls", {
      title: plan.title,
      head: plan.branch,
      base: plan.base_branch,
      draft: true,
      body: "Изменения просмотрены и подтверждены владельцем в Kosmora.\n\nСоздана отдельная ветка. Требуется проверка перед слиянием."
    });
    if (
      pr.draft !== true ||
      pr.head?.sha !== commit.sha ||
      pr.head?.ref !== plan.branch ||
      pr.base?.ref !== plan.base_branch
    )
      throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    return this.#prUrl(pr.html_url);
  }
  private async publicationLookup<T>(path: string, scope: GithubReadScope) {
    try {
      return await this.#request<T>(path, undefined, scope, true);
    } catch (error) {
      if (error instanceof GithubIntegrationError && error.code === "GITHUB_OBJECT_NOT_FOUND")
        return null;
      throw error;
    }
  }

  private async verifyPublicationCommit(
    plan: ChangePlan,
    saved: GithubPublicationCheckpoint,
    scope: GithubReadScope
  ) {
    if (
      !saved.tree ||
      !saved.commit ||
      publicationCommit(plan, saved.tree, saved.date).sha !== saved.commit
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    const commit = await this.publicationLookup<{
      sha: string;
      tree: { sha: string };
      parents: { sha: string }[];
    }>("/git/commits/" + saved.commit, scope);
    if (!commit) return false;
    if (
      commit.sha !== saved.commit ||
      commit.tree.sha !== saved.tree ||
      commit.parents.length !== 1 ||
      commit.parents[0]?.sha !== plan.base_sha
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");

    const original = await this.tree(plan.base_sha, scope);
    const actual = await this.tree(saved.commit, scope);
    if (
      original.truncated ||
      actual.truncated ||
      original.sha !== plan.base_sha ||
      original.tree_sha !== plan.base_tree ||
      actual.sha !== saved.commit ||
      actual.tree_sha !== saved.tree
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    const expected = new Map(
      original.items
        .filter(({ type }) => type !== "tree")
        .map(({ path, mode, type, sha }) => [path, { mode, type, sha }] as const)
    );
    for (const file of plan.files)
      expected.set(file.path, {
        mode: file.mode,
        type: "blob",
        sha: gitObjectHash("blob", file.content)
      });
    const files = actual.items.filter(({ type }) => type !== "tree");
    if (
      files.length !== expected.size ||
      !files.every(({ path, mode, type, sha }) => {
        const file = expected.get(path);
        if (!file || file.mode !== mode || file.type !== type || file.sha !== sha) return false;
        expected.delete(path);
        return true;
      })
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    return true;
  }

  private verifyPublicationPull(plan: ChangePlan, commit: string, pr: PublicationPull) {
    if (
      pr.draft !== true ||
      !pr.body?.split("\n").includes(publicationMarker(plan)) ||
      pr.head?.sha !== commit ||
      pr.head.ref !== plan.branch ||
      pr.base?.ref !== plan.base_branch ||
      pr.head.repo?.full_name !== this.repository ||
      pr.base.repo?.full_name !== this.repository
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    return this.#prUrl(pr.html_url);
  }

  async resumePublication(
    plan: ChangePlan,
    saved: GithubPublicationCheckpoint | undefined,
    scope: GithubReadScope,
    checkpoint: (stage: GithubPublicationCheckpoint) => void,
    dispatch: boolean
  ): Promise<string | null> {
    if (this.publicRead) throw new GithubIntegrationError("GITHUB_ACCESS_DENIED");
    if (
      plan.repository !== this.repository ||
      plan.workspace_scope !== (await this.status(scope)).workspace_scope
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    let state = saved;
    const advance = (
      stage: GithubPublicationCheckpoint["stage"],
      update: Partial<GithubPublicationCheckpoint> = {}
    ) => {
      state = { ...state, date: state?.date ?? new Date().toISOString(), ...update, stage };
      checkpoint(state);
    };
    if (state) {
      if (state.stage === "tree-pending") return null;
      if (!(await this.verifyPublicationCommit(plan, state, scope))) {
        if (state.stage !== "commit-ready") return null;
      } else if (state.stage === "commit-pending" || state.stage === "commit-ready")
        advance("ref-ready");
      if (
        state.stage === "ref-pending" ||
        state.stage === "pr-ready" ||
        state.stage === "pr-pending"
      ) {
        const ref = await this.publicationLookup<{ ref: string; object: { sha: string } }>(
          `/git/ref/heads/${encodeURIComponent(plan.branch)}`,
          scope
        );
        if (!ref) return null;
        if (ref.ref !== `refs/heads/${plan.branch}` || ref.object.sha !== state.commit)
          throw new GithubIntegrationError("GITHUB_CONFLICT");
        if (state.stage === "ref-pending") advance("pr-ready");
        const owner = this.repository.split("/")[0]!;
        const prs = await this.#request<PublicationPull[]>(
          `/pulls?state=all&head=${encodeURIComponent(`${owner}:${plan.branch}`)}&per_page=10`,
          undefined,
          scope
        );
        if (prs.length) {
          if (prs.length !== 1) throw new GithubIntegrationError("GITHUB_CONFLICT");
          return this.verifyPublicationPull(plan, state.commit, prs[0]!);
        }
        if (state.stage === "pr-pending") return null;
      }
    }
    if (!dispatch) return null;
    const head = await this.#branchTree(plan.base_branch, scope);
    if (head.sha !== plan.base_sha || head.tree_sha !== plan.base_tree)
      throw new GithubIntegrationError("GITHUB_BASE_CHANGED");
    if (!state) {
      advance("tree-pending");
      const tree = await this.#request<{ sha: string }>(
        "/git/trees",
        {
          base_tree: plan.base_tree,
          tree: plan.files.map(({ path, content, mode }) => ({ path, content, mode, type: "blob" }))
        },
        scope
      );
      advance("commit-ready", {
        tree: tree.sha,
        commit: publicationCommit(plan, tree.sha, state!.date).sha
      });
    }
    if (state!.stage === "commit-ready") {
      const expected = publicationCommit(plan, state!.tree!, state!.date);
      advance("commit-pending");
      const commit = await this.#request<{ sha: string }>("/git/commits", expected.body, scope);
      if (commit.sha !== expected.sha) throw new GithubIntegrationError("GITHUB_CONFLICT");
      advance("ref-ready");
    }
    if (state!.stage === "ref-ready") {
      const current = await this.publicationLookup<{ ref: string; object: { sha: string } }>(
        `/git/ref/heads/${encodeURIComponent(plan.branch)}`,
        scope
      );
      if (!current) advance("ref-pending");
      const ref =
        current ??
        (await this.#request<{ ref: string; object: { sha: string } }>(
          "/git/refs",
          { ref: `refs/heads/${plan.branch}`, sha: state!.commit },
          scope
        ));
      if (ref.ref !== `refs/heads/${plan.branch}` || ref.object.sha !== state!.commit)
        throw new GithubIntegrationError("GITHUB_CONFLICT");
      advance("pr-ready");
    }
    // A prior successful ref operation must still expose the reviewed SHA before a PR is sent.
    if (state!.stage !== "pr-ready") return null;
    const base = await this.#request<{ object: { sha: string } }>(
      `/git/ref/heads/${encodeURIComponent(plan.base_branch)}`,
      undefined,
      scope
    );
    if (base.object.sha !== plan.base_sha) throw new GithubIntegrationError("GITHUB_BASE_CHANGED");
    const ref = await this.#request<{ ref: string; object: { sha: string } }>(
      `/git/ref/heads/${encodeURIComponent(plan.branch)}`,
      undefined,
      scope
    );
    if (ref.ref !== `refs/heads/${plan.branch}` || ref.object.sha !== state!.commit)
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    advance("pr-pending");
    const pr = await this.#request<PublicationPull>(
      "/pulls",
      {
        title: plan.title,
        head: plan.branch,
        base: plan.base_branch,
        draft: true,
        body:
          "Изменения просмотрены и подтверждены владельцем в Kosmora.\n\n" + publicationMarker(plan)
      },
      scope
    );
    return this.verifyPublicationPull(plan, state!.commit, pr);
  }

  async reconcile(draft: GithubDraft): Promise<string | null> {
    if (draft.plan.repository !== this.repository)
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    if (!draft.published_sha) return null;
    const owner = this.repository.split("/")[0]!;
    const prs = await this.#request<
      Array<{ html_url: string; head: { sha: string }; base: { ref: string } }>
    >(`/pulls?state=all&head=${encodeURIComponent(`${owner}:${draft.plan.branch}`)}&per_page=10`);
    const pr = prs.find(
      (item) => item.head.sha === draft.published_sha && item.base.ref === draft.plan.base_branch
    );
    if (!pr) return null;
    return this.#prUrl(pr.html_url);
  }
  #prUrl(value: string): string {
    try {
      const url = new URL(value);
      const prefix = `/${this.repository}/pull/`;
      if (
        url.origin !== "https://github.com" ||
        url.username ||
        url.password ||
        !url.pathname.startsWith(prefix) ||
        !/^[1-9][0-9]*$/.test(url.pathname.slice(prefix.length)) ||
        url.search ||
        url.hash
      )
        throw new Error("Invalid PR URL");
      return url.href;
    } catch {
      throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    }
  }
  async #branchTree(branch: string, scope?: GithubReadScope) {
    if (!branch || branch.length > 240) throw new GithubIntegrationError("GITHUB_INVALID_FILE");
    const ref = await this.#request<{ ref: string; object: { type: string; sha: string } }>(
      `/git/ref/heads/${encodeURIComponent(branch)}`,
      undefined,
      scope
    );
    if (ref.ref !== `refs/heads/${branch}` || ref.object?.type !== "commit")
      throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    const tree = await this.tree(sha(ref.object.sha), scope);
    if (tree.sha !== ref.object.sha) throw new GithubIntegrationError("GITHUB_UNAVAILABLE");
    return tree;
  }
}

export class GithubDraftStore {
  private stopping = false;
  private operations = new Map<symbol, { owner: string; done: Promise<void> }>();
  private ownerFences = new Map<string, { epoch: number | null; drained: boolean }>();
  constructor(readonly sqlite: DatabaseSync) {}
  writable(owner: string): boolean {
    return (
      !this.stopping &&
      !this.ownerFences.has(owner) &&
      !this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner)
    );
  }
  async operation<T>(owner: string, execute: () => Promise<T>): Promise<T> {
    if (!this.writable(owner)) throw new GithubIntegrationError("GITHUB_CONFLICT");
    const key = Symbol();
    let settled = () => {};
    const done = new Promise<void>((resolve) => {
      settled = resolve;
    });
    this.operations.set(key, { owner, done });
    try {
      return await execute();
    } finally {
      this.operations.delete(key);
      settled();
    }
  }
  async quiesceOwner(owner: string): Promise<void> {
    const row = this.sqlite
      .prepare("SELECT epoch,state FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner);
    const fence = this.ownerFences.get(owner) ?? {
      epoch: row?.state === "quiescing" ? Number(row.epoch) : null,
      drained: false
    };
    this.ownerFences.set(owner, fence);
    await Promise.all(
      [...this.operations.values()].filter((op) => op.owner === owner).map((op) => op.done)
    );
    fence.drained = true;
  }
  resumeOwner(owner: string): void {
    const fence = this.ownerFences.get(owner);
    if (!fence) return;
    const row = this.sqlite
      .prepare("SELECT epoch,state FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner);
    if (
      !fence.drained ||
      (row && row.state !== "active") ||
      (fence.epoch !== null && Number(row?.epoch) !== fence.epoch)
    )
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    this.ownerFences.delete(owner);
  }
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all([...this.operations.values()].map((op) => op.done));
  }
  get(id: string, owner: string): GithubDraft | null {
    const row = this.sqlite
      .prepare(
        "SELECT id, project_id, status, plan_json, pr_url, published_sha, created_at FROM github_change_drafts WHERE id = ? AND owner_id = ?"
      )
      .get(id, owner);
    if (!row) return null;
    const { plan_json, ...draft } = row;
    return { ...draft, plan: JSON.parse(String(plan_json)) as ChangePlan } as GithubDraft;
  }
  list(project: string, owner: string): GithubDraft[] {
    return this.sqlite
      .prepare(
        "SELECT id FROM github_change_drafts WHERE project_id = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 20"
      )
      .all(project, owner)
      .map((row) => this.get(String(row.id), owner)!);
  }
  async create(
    owner: string,
    project: string,
    integration: GithubIntegration,
    input: Parameters<GithubIntegration["prepare"]>[1]
  ): Promise<GithubDraft> {
    if (!this.writable(owner)) throw new GithubIntegrationError("GITHUB_CONFLICT");
    const id = randomUUID();
    const plan = await integration.prepare(id, input);
    if (!this.writable(owner)) throw new GithubIntegrationError("GITHUB_CONFLICT");
    const now = new Date().toISOString();
    this.sqlite
      .prepare(
        "INSERT INTO github_change_drafts (id, owner_id, project_id, plan_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(id, owner, project, JSON.stringify(plan), now, now);
    return this.get(id, owner)!;
  }
  claim(id: string, owner: string, hash: string): GithubDraft {
    if (!this.writable(owner)) throw new GithubIntegrationError("GITHUB_CONFLICT");
    const draft = this.get(id, owner);
    if (!draft || draft.status !== "review" || draft.plan.review_hash !== hash)
      throw new GithubIntegrationError("GITHUB_CONFLICT");
    const result = this.sqlite
      .prepare(
        "UPDATE github_change_drafts SET status = 'publishing', updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'review'"
      )
      .run(new Date().toISOString(), id, owner);
    if (result.changes !== 1) throw new GithubIntegrationError("GITHUB_CONFLICT");
    return draft;
  }
  finish(id: string, owner: string, url: string | null): void {
    this.sqlite
      .prepare(
        "UPDATE github_change_drafts SET status = ?, pr_url = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'publishing'"
      )
      .run(url ? "published" : "uncertain", url, new Date().toISOString(), id, owner);
  }
  release(id: string, owner: string): void {
    this.sqlite
      .prepare(
        "UPDATE github_change_drafts SET status = 'review', updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'publishing' AND published_sha IS NULL"
      )
      .run(new Date().toISOString(), id, owner);
  }
  checkpoint(id: string, owner: string, commit: string): void {
    this.sqlite
      .prepare(
        "UPDATE github_change_drafts SET published_sha = ? WHERE id = ? AND owner_id = ? AND status = 'publishing'"
      )
      .run(sha(commit), id, owner);
  }
  reconcile(id: string, owner: string, url: string, commit?: string): void {
    this.sqlite
      .prepare(
        "UPDATE github_change_drafts SET status = 'published', pr_url = ?, published_sha = COALESCE(?, published_sha), updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('publishing', 'uncertain')"
      )
      .run(url, commit ? sha(commit) : null, new Date().toISOString(), id, owner);
  }
}
