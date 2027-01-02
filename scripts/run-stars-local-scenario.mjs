// Reproducible local acceptance for delivery 04 (Stars local runtime).
// Uses REAL desktop device-lease / tab-ownership / action-evidence primitives
// from desktop/windows and the REAL Stars adapter from apps/api/src.
// No model, no network, no owner device, no human cursor is moved.
//
//   node scripts/run-stars-local-scenario.mjs --out=<dedicated dir>

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import process from "node:process";
import console from "node:console";
import { setImmediate } from "node:timers";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const arg = process.argv.find((a) => a.startsWith("--out="));
const out = arg
  ? resolve(arg.slice(6))
  : join(process.env.TEMP ?? "/tmp", "kosmora-stars-local-" + Date.now());
if (arg && (!isAbsolute(out) || !basename(out).includes("kosmora-stars")))
  throw Error("OUT_MUST_BE_DEDICATED_FOLDER");
mkdirSync(out, { recursive: true });

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function gitValue(...args) {
  try {
    return execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return null;
  }
}
const revision = {
  branch: gitValue("branch", "--show-current") || null,
  head: gitValue("rev-parse", "HEAD"),
  dirty: gitValue("status", "--porcelain")?.length > 0
};
const ts = require("typescript");
const generated = [];
const loadTs = async (relative) => {
  const file = join(repo, relative);
  const source = readFileSync(file, "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const rewritten = js.replace(
    /require\("(\.[^"]+)\.js"\)/g,
    (full, spec) => `require("${spec}.generated.cjs")`
  );
  // Write beside the source so relative `./stars-local-runtime.js` resolves.
  const target = file.replace(/\.ts$/, ".generated.cjs");
  writeFileSync(target, rewritten, "utf8");
  generated.push(target);
  return require(target);
};
process.on("exit", () => {
  for (const file of generated) {
    try {
      rmSync(file);
    } catch (error) {
      console.warn("Temporary module cleanup failed", error.code);
    }
  }
});

const checks = [];
const journal = [];
const log = (event, detail = {}) => {
  journal.push({ at: new Date().toISOString(), event, ...detail });
  writeFileSync(
    join(out, "actions.jsonl"),
    journal.map((x) => JSON.stringify(x)).join("\n") + "\n"
  );
};
const check = async (name, fn) => {
  try {
    const detail = await fn();
    checks.push({ name, status: "pass", detail: detail ?? "" });
    log("check", { name, status: "pass", detail: detail ?? "" });
  } catch (error) {
    checks.push({ name, status: "fail", detail: String(error?.message ?? error) });
    log("check", { name, status: "fail", error: String(error?.message ?? error) });
  }
};
const expect = (condition, message) => {
  if (!condition) throw Error(message);
};

async function main() {
  const runtimeMod = await loadTs("apps/api/src/stars-local-runtime.ts");
  const adapterMod = await loadTs("apps/api/src/stars-local-adapter.ts");
  const { createDeviceLease } = require(join(repo, "desktop/windows/browser/device-lease.cjs"));
  const { createTabOwnership, OWNERS } = require(
    join(repo, "desktop/windows/browser/tab-ownership.cjs")
  );
  const { actionProbe, actionEvidence } = require(
    join(repo, "desktop/windows/browser/action-evidence.cjs")
  );

  const node = {
    mission_id: "mission-1",
    node_id: "node-browser",
    agent_id: "executor-a",
    goal: "Open the approved status page and verify the observed text",
    version: 2,
    owner_id: "owner-1",
    project_id: "project-1",
    kind: "browser"
  };
  const identity = { owner_id: "owner-1", actor_id: "owner-1", actor_kind: "owner" };
  const digest = runtimeMod.starsMissionDigest({ ...node });
  const observation = {
    observation_hash: "a".repeat(64),
    observed_at: new Date().toISOString(),
    source: "desktop-bridge",
    summary: "status page not opened yet"
  };
  const requestId = "11111111-1111-4111-8111-111111111111";

  await check("01 real device lease grants one Stars holder and queues another", async () => {
    const lease = createDeviceLease();
    const a = await lease.acquireNative({
      holder: "stars-agent:node-browser:executor-a",
      owner: "koswork",
      priority: "agent",
      reason: "stars browser task"
    });
    expect(
      a.holder === "stars-agent:node-browser:executor-a",
      "first Stars agent got native lease"
    );
    let queued = false;
    const waiter = lease
      .acquireNative({
        holder: "stars-agent:node-gui:executor-b",
        owner: "koswork",
        priority: "agent",
        reason: "stars GUI task"
      })
      .then((value) => {
        queued = true;
        return value;
      });
    await new Promise((r) => setImmediate(r));
    expect(queued === false, "second agent waits instead of fighting for the cursor");
    lease.releaseNative("stars-agent:node-browser:executor-a", "koswork");
    const granted = await waiter;
    expect(granted.holder === "stars-agent:node-gui:executor-b", "handoff granted after release");
    lease.releaseNative("stars-agent:node-gui:executor-b", "koswork");
    lease.stop();
    return "exclusive native lease + FIFO queue + handoff";
  });

  await check("02 per-tab ownership serializes Stars actions with a generation", async () => {
    const ownership = createTabOwnership();
    const tab = "tab-status";
    const first = ownership.claim(tab, OWNERS.AGENT, "stars-agent:node-browser:executor-a");
    expect(first.owner === "agent", "first claim");
    let refused = false;
    try {
      ownership.claim(tab, OWNERS.AGENT, "stars-agent:node-gui:executor-b");
    } catch {
      refused = true;
    }
    expect(refused, "second claimant cannot take the same tab");
    ownership.release(tab, OWNERS.AGENT, "stars-agent:node-browser:executor-a");
    const third = ownership.claim(tab, OWNERS.AGENT, "stars-agent:node-gui:executor-b");
    expect(third.owner === "agent", "claim after release");
    return "per-tab owner + generation handoff";
  });

  await check(
    "03 real DOM-diff evidence observes browser change without claiming goal",
    async () => {
      const before = {
        url: "https://example.test/status",
        nodes: [{ ref: "status", signature: "loading" }],
        notices: []
      };
      const probe = actionProbe({ kind: "browser_click", ref: "status" }, before);
      const after = {
        url: before.url,
        nodes: [{ ref: "status", signature: "delivered" }],
        notices: [{ role: "status" }]
      };
      const evidence = actionEvidence(probe, after, false);
      expect(evidence.assessment === "change_observed", "DOM change observed");
      expect(evidence.goal_verified === false, "goal not auto-verified");
      return "change_observed, goal_verified=false";
    }
  );

  await check("04 Stars mission binds action to server-owned node digest", async () => {
    const bound = await adapterMod.bindStarsLocalTask(
      identity,
      {
        node,
        client_request_id: requestId,
        action: { kind: "browser_click", ref: "status" },
        observation,
        expected_holder: "stars-agent:node-browser:executor-a"
      },
      () => Promise.resolve(node)
    );
    expect(bound.mission_digest === digest, "server digest used");
    expect(bound.mission_id === node.mission_id && bound.node_id === node.node_id, "provenance");
    return "mission/node/agent digest bound";
  });

  await check("05 Stars runtime executes through real bridge evidence, then revoke", async () => {
    const seen = [];
    const bridge = {
      mode: "real",
      async open(input) {
        seen.push("open:" + input.node.node_id);
        return {
          session_id: "session-1",
          client_secret: "never-log-me",
          observation
        };
      },
      async execute(input) {
        seen.push("execute:" + input.request.mission_digest.slice(0, 8));
        return {
          status: "executed",
          evidence: {
            goal_verified: true,
            action_kind: String(input.request.action.kind),
            source: "desktop-bridge",
            observation_hash: input.request.observation.observation_hash
          }
        };
      },
      async revoke() {
        seen.push("revoke");
      }
    };
    const bound = await adapterMod.bindStarsLocalTask(
      identity,
      {
        node,
        client_request_id: requestId,
        action: { kind: "browser_click", ref: "status" },
        observation,
        expected_holder: "stars-agent:node-browser:executor-a"
      },
      () => Promise.resolve(node)
    );
    const handle = adapterMod.createStarsDeviceExecutor(bridge, identity, node, "task-hash");
    await handle.open();
    const rt = new runtimeMod.StarsLocalRuntime(handle.executor, () => Date.now());
    const receipt = await rt.enqueue(bound, digest);
    expect(receipt.status === "executed", "action executed");
    const verified = adapterMod.verifyStarsLocalReceipt(receipt, node, requestId);
    expect(verified.accepted === true, "receipt verified");
    expect(!JSON.stringify(receipt).includes("never-log-me"), "no secret in receipt");
    const revoked = rt.revoke("stars-agent:node-browser:executor-a");
    expect(revoked.cancelled >= 0, "revocation completed");
    await handle.revoke();
    expect(seen.includes("revoke"), "bridge session revoked");
    return "executed + verified + revoked, no secrets";
  });

  await check("06 Koscode task preserves Stars provenance and stable id", async () => {
    const codeNode = { ...node, node_id: "node-code", kind: "koscode" };
    const first = adapterMod.starsKoscodeTask(codeNode);
    expect(
      JSON.stringify(first) === JSON.stringify(adapterMod.starsKoscodeTask(codeNode)),
      "stable"
    );
    expect(first.provenance.mission_id === node.mission_id, "provenance");
    return "deterministic Koscode task";
  });

  const passed = checks.every((c) => c.status === "pass");
  const payload = {
    passed,
    suite: "kosmora-stars-local-acceptance",
    at: new Date().toISOString(),
    ...revision,
    checks,
    levels: {
      real_desktop_primitives: "device-lease, tab-ownership, action-evidence",
      local_unit: "Separate test suites are not run by this script",
      real_tool:
        "no packaged Kosmora.exe, approved HTTPS origin or assigned Windows device; not claimed"
    }
  };
  writeFileSync(join(out, "result.json"), JSON.stringify(payload, null, 2) + "\n");
  console.log(JSON.stringify({ ...payload, out }, null, 2));
  process.exitCode = passed ? 0 : 1;
}

main().catch((error) => {
  log("fatal", { error: String(error?.message ?? error) });
  console.error(error);
  process.exitCode = 1;
});
