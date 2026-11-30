/**
 * Prepare the owner-assigned Koscode live-acceptance repository.
 *
 * Creates (or verifies) the base branch with the exact three-file layout the
 * live acceptance script requires: README.md, src/add.mjs, src/add.test.mjs.
 * The function under test is intentionally wrong (subtraction), so the first
 * check of the acceptance loop genuinely fails before the fix.
 *
 * Idempotent: if the branch already exists with the expected tree, it verifies
 * the content and exits without rewriting anything. It never touches `main`.
 *
 * Usage:
 *   node scripts/prepare-coscode-live-repo.mjs <owner/repo> [branch]
 * Default branch: ops/coscode-live-acceptance
 * Requires: gh CLI authenticated with repo scope (or GIT_* env overrides).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repository = process.argv[2];
const branch = process.argv[3] ?? "ops/coscode-live-acceptance";
assert.ok(
  repository && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository),
  "USAGE: node scripts/prepare-coscode-live-repo.mjs <owner/repo> [branch]"
);

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const git = (args, cwd) => execFileSync("git", args, { encoding: "utf8", cwd }).trim();

// 1) The repository must exist and be writable by the current token.
const info = JSON.parse(gh(["api", `repos/${repository}`]));
assert.equal(info.permissions.push, true, "REPO_PUSH_DENIED");
console.log(
  `repository: ${repository} (default branch: ${info.default_branch}, private: ${info.private})`
);

// 2) Does the acceptance branch already exist?
let existing = null;
try {
  existing = JSON.parse(gh(["api", `repos/${repository}/git/ref/heads/${branch}`])).object.sha;
  console.log(`branch ${branch} exists at ${existing}`);
} catch {
  console.log(`branch ${branch} absent; it will be created`);
}

const workdir = await mkdtemp(join(tmpdir(), "coscode-live-prepare-"));
try {
  const main = info.default_branch;
  git(["clone", "--quiet", "--no-checkout", `https://github.com/${repository}.git`, "."], workdir);
  git(["config", "user.email", "koscode@users.noreply.github.com"], workdir);
  git(["config", "user.name", "Koscode live acceptance"], workdir);
  git(["config", "core.autocrlf", "false"], workdir);
  git(["checkout", "--quiet", main], workdir);

  if (existing) {
    // Verify the existing branch: exactly the three expected files, correct shape.
    git(["checkout", "--quiet", branch], workdir);
    const tree = git(["ls-files"], workdir).split("\n").filter(Boolean).sort();
    assert.deepEqual(
      tree,
      ["README.md", "src/add.mjs", "src/add.test.mjs"],
      "BRANCH_LAYOUT_MISMATCH"
    );
    const add = await readFile(join(workdir, "src/add.mjs"), "utf8");
    const test = await readFile(join(workdir, "src/add.test.mjs"), "utf8");
    assert.match(add, /export const add = \(a, b\) => a - b;/, "ADD_NOT_THE_EXPECTED_BUG");
    assert.match(test, /assert\.equal\(add\(2, 3\), 5\);/, "TEST_NOT_THE_EXPECTED_SHAPE");
    const sha = git(["rev-parse", `refs/heads/${branch}`], workdir);
    console.log(`branch verified: three-file layout intact, base sha ${sha}`);
    console.log(`approval variable: COSCODE_LIVE_GITHUB_APPROVE=${repository}:${branch}`);
    console.log(`optional base pin:  COSCODE_LIVE_GITHUB_BASE_SHA=${sha}`);
    console.log("nothing was rewritten; the branch is ready for the live acceptance script");
  } else {
    // Create the acceptance branch from the repository's default branch content
    // baseline: exactly three files, independent of what else lives on main.
    git(["checkout", "--quiet", "--orphan", branch], workdir);
    git(["rm", "-r", "--quiet", "-f", "."], workdir).toString();
    await mkdir(join(workdir, "src"), { recursive: true });
    await writeFile(
      join(workdir, "README.md"),
      "# Koscode live acceptance\n\n" +
        "Synthetic three-file layout for the Koscode Draft PR live acceptance\n" +
        "(apps/api/test/code-agent-live-github.acceptance.ts). Contains only the\n" +
        "small function under repair and its test; no secrets, no workflows.\n",
      "utf8"
    );
    await writeFile(join(workdir, "src/add.mjs"), "export const add = (a, b) => a - b;\n", "utf8");
    await writeFile(
      join(workdir, "src/add.test.mjs"),
      "import assert from 'node:assert/strict';\n" +
        "import { add } from './add.mjs';\n" +
        "assert.equal(add(2, 3), 5);\n",
      "utf8"
    );
    git(["add", "."], workdir);
    git(
      ["commit", "-q", "-m", "coscode live acceptance baseline: broken add() and its test"],
      workdir
    );
    git(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], workdir);
    const sha = git(["rev-parse", "HEAD"], workdir);
    console.log(`branch created: ${branch} at ${sha}`);
    console.log(`approval variable: COSCODE_LIVE_GITHUB_APPROVE=${repository}:${branch}`);
    console.log(`optional base pin:  COSCODE_LIVE_GITHUB_BASE_SHA=${sha}`);
    console.log(
      "next: run apps/api/test/code-agent-live-github.acceptance.ts with GH_TOKEN and CODE_AGENT_TEST_IMAGE"
    );
  }
} finally {
  await rm(workdir, { recursive: true, force: true });
}

function mkdir(path, options) {
  return import("node:fs/promises").then((fs) => fs.mkdir(path, options));
}
