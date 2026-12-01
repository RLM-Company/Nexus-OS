"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  createExecutorBridge,
  capabilityForAction,
  NATIVE_INPUT_KINDS,
  ExecutorTargetError
} = require("../executor-bridge.cjs");
const { CAPABILITIES, NATIVE_FOCUS_OPERATIONS } = require("../executor-target.cjs");

test("target descriptor is a frozen local target without credentials", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a", workspaceId: "ws-1" });
  const target = bridge.target();
  assert.equal(target.target_id, "local-device");
  assert.equal(target.kind, "local");
  assert.equal(target.owner_id, "owner-a");
  assert.equal(target.workspace_id, "ws-1");
  assert.deepEqual(target.credentials, {});
  assert.ok(Object.isFrozen(target));
  assert.throws(
    () => createExecutorBridge({ workspaceId: "ws-1" }),
    (e) => e instanceof ExecutorTargetError && e.code === "TARGET_OWNER_REQUIRED"
  );
});

test("observation and meta kinds authorize without a capability and never require the lease", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a" });
  for (const kind of [
    "observe",
    "wait",
    "list_apps",
    "find_apps",
    "ask_user",
    "done",
    "work_plan",
    "work_step",
    "work_switch",
    "browser_read",
    "browser_read_text",
    "browser_find_text",
    "browser_screenshot",
    "browser_tabs"
  ]) {
    const receipt = bridge.authorize({ kind });
    assert.equal(receipt.capability, null, kind);
    assert.equal(receipt.native_lease_required, false, kind);
    assert.equal(receipt.observation_only, true, kind);
  }
});

test("every device-effect kind maps to its real environment capability", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a" });
  const expected = {
    browser_open: CAPABILITIES.BROWSER,
    browser_search: CAPABILITIES.BROWSER,
    browser_switch: CAPABILITIES.BROWSER,
    browser_close: CAPABILITIES.BROWSER,
    browser_back: CAPABILITIES.BROWSER,
    browser_forward: CAPABILITIES.BROWSER,
    browser_reload: CAPABILITIES.BROWSER,
    browser_click: CAPABILITIES.DOM_INPUT,
    browser_click_at: CAPABILITIES.DOM_INPUT,
    browser_fill: CAPABILITIES.DOM_INPUT,
    browser_key: CAPABILITIES.DOM_INPUT,
    browser_scroll: CAPABILITIES.DOM_INPUT,
    browser_upload: CAPABILITIES.FILES,
    browser_download: CAPABILITIES.DOWNLOADS,
    workspace_read: CAPABILITIES.FILES,
    workspace_read_text: CAPABILITIES.FILES,
    workspace_office_commit: CAPABILITIES.FILES,
    workspace_create_docx: CAPABILITIES.FILES,
    workspace_backups: CAPABILITIES.FILES,
    workspace_restore: CAPABILITIES.FILES,
    click: CAPABILITIES.NATIVE_FOCUS,
    type_text: CAPABILITIES.NATIVE_FOCUS,
    press: CAPABILITIES.NATIVE_FOCUS,
    scroll: CAPABILITIES.NATIVE_FOCUS,
    hover: CAPABILITIES.NATIVE_FOCUS,
    drag: CAPABILITIES.NATIVE_FOCUS,
    focus: CAPABILITIES.NATIVE_FOCUS,
    open_app: CAPABILITIES.NATIVE_FOCUS,
    open_url: CAPABILITIES.NATIVE_FOCUS,
    open_file: CAPABILITIES.NATIVE_FOCUS
  };
  for (const [kind, capability] of Object.entries(expected)) {
    const receipt = bridge.authorize({ kind });
    assert.equal(receipt.capability, capability, kind);
    assert.equal(receipt.operation, kind, kind);
    assert.equal(receipt.credential_copied, false, kind);
  }
});

test("native-lease flag follows the real enforcement points", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a" });
  for (const kind of NATIVE_INPUT_KINDS)
    assert.equal(bridge.authorize({ kind }).native_lease_required, true, kind);
  for (const kind of ["browser_open", "browser_download", "workspace_read", "browser_read_text"])
    assert.equal(bridge.authorize({ kind }).native_lease_required, false, kind);
  // executor-target's frozen contract list stays consistent with bridge kinds.
  // click_at/key/computer_click/computer_key are contract names for the same
  // real operations as browser_click_at/browser_key (native focus input).
  const aliases = {
    click_at: "browser_click_at",
    key: "browser_key",
    computer_click: "click",
    computer_key: "press"
  };
  for (const kind of NATIVE_FOCUS_OPERATIONS) {
    const actual = aliases[kind] ?? kind;
    assert.ok(
      NATIVE_INPUT_KINDS.has(actual),
      "executor-target native op missing from bridge: " + kind + " (as " + actual + ")"
    );
  }
});

test("foreign owner, unknown kinds and malformed actions fail closed", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a" });
  assert.throws(
    () => capabilityForAction("unknown_action"),
    (e) => e.code === "TARGET_OPERATION_INVALID"
  );
  assert.throws(
    () => capabilityForAction(""),
    (e) => e.code === "TARGET_OPERATION_INVALID"
  );
  assert.throws(
    () => capabilityForAction("x".repeat(121)),
    (e) => e.code === "TARGET_OPERATION_INVALID"
  );
  // A remote target without native capability refuses native input.
  const { remoteTarget } = require("../executor-target.cjs");
  const remote = remoteTarget({
    targetId: "runner-1",
    ownerId: "owner-a",
    capabilities: [CAPABILITIES.DOM_READ]
  });
  assert.throws(
    () =>
      require("../executor-target.cjs").authorize(remote, "click", {
        ownerId: "owner-a",
        operationKind: CAPABILITIES.NATIVE_FOCUS
      }),
    (e) => e.code === "TARGET_CAPABILITY_MISSING"
  );
  assert.throws(
    () =>
      require("../executor-target.cjs").authorize(remote, "click", {
        ownerId: "owner-b",
        operationKind: CAPABILITIES.NATIVE_FOCUS
      }),
    (e) => e.code === "TARGET_OWNER_MISMATCH"
  );
});

test("checkpoint carries opaque ids only, never credentials or grants", () => {
  const bridge = createExecutorBridge({ ownerId: "owner-a", workspaceId: "ws-1" });
  const checkpoint = bridge.checkpoint({
    taskId: "task-1",
    checkpointIds: ["c1", "c2"],
    summary: "Plan checked"
  });
  assert.equal(checkpoint.target_id, "local-device");
  assert.deepEqual(checkpoint.checkpoint_ids, ["c1", "c2"]);
  assert.deepEqual(checkpoint.credentials, {});
  assert.deepEqual(checkpoint.device_grants, []);
});
