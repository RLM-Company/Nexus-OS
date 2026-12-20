import { GithubIntegration, GithubIntegrationError } from "./github-integration.js";
import { readGithubToken } from "./integrations/custom-connector-isolation.js";

export function configuredGithub(env: NodeJS.ProcessEnv, production: boolean) {
  const token = readGithubToken(env);
  return new GithubIntegration({
    publicRead: env.GITHUB_PUBLIC_READ === "true",
    ownerId: env.GITHUB_OWNER_ID ?? (production ? "" : "local-owner"),
    ...(token ? { token } : {}),
    ...(env.GITHUB_REPOSITORY ? { repository: env.GITHUB_REPOSITORY } : {})
  });
}

export async function githubPreflight(env: NodeJS.ProcessEnv, args: string[]) {
  const [mode, owner, repository, expected] = args;
  if (
    args.length !== 4 ||
    !owner?.trim() ||
    !repository ||
    !/^[a-f0-9]{40}$/u.test(expected ?? "") ||
    (mode !== "public" && mode !== "private")
  )
    throw Error("INVALID_PREFLIGHT_ARGUMENTS");
  if (
    env.GITHUB_OWNER_ID !== owner ||
    env.GITHUB_REPOSITORY !== repository ||
    !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/u.test(repository) ||
    [".", ".."].includes(repository.split("/")[1] ?? "")
  )
    throw Error("GITHUB_BINDING_MISMATCH");
  if (
    mode === "private"
      ? env.GITHUB_PUBLIC_READ !== "false" || !env.GITHUB_TOKEN_FILE
      : env.GITHUB_PUBLIC_READ !== "true"
  )
    throw Error("GITHUB_MODE_MISMATCH");
  const github = configuredGithub(env, true);
  const status = await github.status();
  if (
    status.private !== (mode === "private") ||
    status.configured !== (mode === "private") ||
    !status.default_branch
  )
    throw Error("GITHUB_MODE_MISMATCH");
  const tree = await github.tree(status.default_branch);
  if (tree.sha !== expected) throw Error("GITHUB_BASE_CHANGED");
  if (
    tree.truncated ||
    !Array.isArray(tree.items) ||
    !tree.items.some((item) => item.type === "blob")
  )
    throw Error("GITHUB_INCOMPLETE_TREE");
  return { mode, sha: tree.sha, read: "verified", publication: "untested" };
}

if (import.meta.main) {
  githubPreflight(process.env, process.argv.slice(2)).then(
    (result) => console.log(JSON.stringify(result)),
    (error: unknown) => {
      const code =
        error instanceof GithubIntegrationError
          ? error.code
          : error instanceof Error &&
              /^(?:GITHUB_(?:BINDING_MISMATCH|MODE_MISMATCH|BASE_CHANGED|INCOMPLETE_TREE)|INVALID_(?:PREFLIGHT_ARGUMENTS|GITHUB_TOKEN_SOURCE|GITHUB_TOKEN_FILE))$/u.test(
                error.message
              )
            ? error.message
            : "PREFLIGHT_FAILED";
      console.error(JSON.stringify({ code }));
      process.exitCode = 1;
    }
  );
}
