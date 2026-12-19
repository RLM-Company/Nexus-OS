import assert from "node:assert/strict";
import { test } from "node:test";
import { collectSnapshot } from "../collect-staging-acceptance.mjs";

const commit = "a".repeat(40);
const ids = Array.from({ length: 11 }, (_, i) => i + 10);
const root = "/repos/RLM-Company/Nexus-OS/actions/runs/";
const makeReader = (mutate = () => {}) => {
  const calls = [];
  return {
    calls,
    read: async (path) => {
      calls.push(path);
      assert.ok(path.startsWith(root));
      const [idText, type] = path.slice(root.length).split("/");
      const id = Number(idText);
      const run = {
        id,
        run_attempt: 2,
        workflow_id: id + 100,
        event: "push",
        head_sha: commit,
        repository: { full_name: "RLM-Company/Nexus-OS", private_metadata: "not retained" },
        status: "completed",
        conclusion: "success",
        secret: "not retained"
      };
      const job = {
        id: id + 1000,
        name: "verify",
        head_sha: commit,
        run_id: id,
        run_attempt: 2,
        status: "completed",
        conclusion: "success",
        steps: [{ name: "fixture", status: "completed", conclusion: "success", token: "hidden" }]
      };
      if (type) assert.equal(path, root + id + "/attempts/2/jobs?per_page=100");
      const result = type ? { total_count: 1, jobs: [job] } : run;
      mutate(result, path, calls);
      return result;
    }
  };
};

test("collects only exact-attempt GET paths and projects non-sensitive fields", async () => {
  const { read, calls } = makeReader();
  const result = await collectSnapshot(commit, ids, read);
  assert.equal(result.workflows.length, 11);
  assert.equal(calls.length, 33);
  assert.equal(result.workflows[0].run.run_attempt, 2);
  assert.equal(result.workflows[0].jobs[0].head_sha, commit);
  assert.doesNotMatch(JSON.stringify(result), /not retained|hidden|secret/u);
});

test("rejects malformed candidate or run list before any read", async () => {
  const { read, calls } = makeReader();
  await assert.rejects(collectSnapshot("main", ids, read), /COLLECTION_INPUT_INVALID/u);
  await assert.rejects(collectSnapshot(commit, ids.slice(1), read), /COLLECTION_INPUT_INVALID/u);
  await assert.rejects(
    collectSnapshot(commit, [...ids.slice(1), ids[1]], read),
    /COLLECTION_INPUT_INVALID/u
  );
  assert.equal(calls.length, 0);
});

test("rejects wrong repository, stale SHA and missing attempt metadata", async () => {
  for (const mutate of [
    (run) => (run.repository.full_name = "other/repo"),
    (run) => (run.head_sha = "b".repeat(40)),
    (run) => delete run.run_attempt
  ]) {
    const { read } = makeReader((value, path) => {
      if (path === root + ids[0]) mutate(value);
    });
    await assert.rejects(collectSnapshot(commit, ids, read), /COLLECTION_RUN_IDENTITY_INVALID/u);
  }
});

test("rejects partial job pages and job metadata that cannot prove exact identity", async () => {
  for (const mutate of [
    (page) => (page.total_count = 2),
    (page) => delete page.jobs[0].head_sha,
    (page) => (page.jobs[0].run_attempt = 1)
  ]) {
    const { read } = makeReader((value, path) => {
      if (path.includes("/jobs?")) mutate(value);
    });
    await assert.rejects(collectSnapshot(commit, ids, read), /COLLECTION_/u);
  }
});

test("rejects a rerun or state change while collecting evidence", async () => {
  const { read } = makeReader((value, path, calls) => {
    if (path === root + ids[0] && calls.length > 22) value.run_attempt = 3;
  });
  await assert.rejects(collectSnapshot(commit, ids, read), /COLLECTION_RUN_CHANGED/u);
});
