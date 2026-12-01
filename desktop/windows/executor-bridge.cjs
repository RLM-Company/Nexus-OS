"use strict";

/**
 * Typed bridge between the running desktop runtime and executor-target
 * descriptors (Harness 1 / Stars, voice, Games hosts).
 *
 * The bridge answers two questions for external orchestration hosts and for
 * the session loop itself: "what may execute here" (target descriptor) and
 * "is this already-validated action allowed for this target" (capability
 * authorization). It never performs actions, copies credentials or expands
 * device grants: computer-policy validation, identity checks, the device
 * lease and the session guards remain the only enforcement layers.
 */

const {
  CAPABILITIES,
  NATIVE_FOCUS_OPERATIONS,
  ExecutorTargetError,
  localTarget,
  authorize,
  portableCheckpoint
} = require("./executor-target.cjs");

// Observation and meta kinds carry no device effect and need no capability.
const OBSERVATION_KINDS = new Set([
  "observe",
  "wait",
  "list_apps",
  "find_apps",
  "ask_user",
  "done",
  "work_plan",
  "work_step",
  "work_switch",
  "browser_tabs",
  "browser_read",
  "browser_read_text",
  "browser_find_text",
  "browser_screenshot"
]);

// Browser engine commands that stay inside the Koswork browser shell.
const BROWSER_COMMAND_KINDS = new Set([
  "browser_open",
  "browser_search",
  "browser_switch",
  "browser_close",
  "browser_back",
  "browser_forward",
  "browser_reload"
]);

// Kinds that move the shared native cursor/keyboard focus, matching the real
// enforcement points: browser engine inputGuard paths (click/fill/key/
// click_at/scroll/upload) and the whole native computer environment.
const NATIVE_INPUT_KINDS = new Set([
  "browser_click",
  "browser_click_at",
  "browser_fill",
  "browser_key",
  "browser_scroll",
  "browser_upload",
  "open_app",
  "open_url",
  "open_file",
  "focus",
  "hover",
  "click",
  "type_text",
  "press",
  "scroll",
  "drag"
]);

function capabilityForAction(kind) {
  if (typeof kind !== "string" || !kind || kind.length > 120)
    throw new ExecutorTargetError("TARGET_OPERATION_INVALID");
  if (OBSERVATION_KINDS.has(kind)) return null;
  if (kind === "browser_download") return CAPABILITIES.DOWNLOADS;
  if (kind === "browser_upload") return CAPABILITIES.FILES;
  if (BROWSER_COMMAND_KINDS.has(kind)) return CAPABILITIES.BROWSER;
  if (kind.startsWith("browser_")) return CAPABILITIES.DOM_INPUT;
  if (kind.startsWith("workspace_")) return CAPABILITIES.FILES;
  if (NATIVE_INPUT_KINDS.has(kind)) return CAPABILITIES.NATIVE_FOCUS;
  throw new ExecutorTargetError("TARGET_OPERATION_INVALID");
}

/**
 * Build the bridge for one owner session. The workspaceId is the already
 * connected Koswork workspace snapshot id; it is opaque data, not authority.
 */
function createExecutorBridge({ ownerId, workspaceId = null } = {}) {
  if (!ownerId || typeof ownerId !== "string")
    throw new ExecutorTargetError("TARGET_OWNER_REQUIRED");
  const target = localTarget({ ownerId, workspaceId });
  return {
    target() {
      return target;
    },
    authorize(action) {
      const kind = typeof action === "string" ? action : action?.kind;
      const capability = capabilityForAction(kind);
      if (capability === null)
        return Object.freeze({
          target_id: target.target_id,
          kind: target.kind,
          operation: kind,
          capability: null,
          native_lease_required: false,
          observation_only: true,
          credential_copied: false
        });
      const receipt = authorize(target, kind, { ownerId, operationKind: capability });
      return Object.freeze({
        ...receipt,
        native_lease_required: receipt.native_lease_required || NATIVE_INPUT_KINDS.has(kind)
      });
    },
    checkpoint({ taskId, checkpointIds = [], summary = "" } = {}) {
      return portableCheckpoint({ target, taskId, checkpointIds, summary });
    }
  };
}

module.exports = {
  createExecutorBridge,
  capabilityForAction,
  NATIVE_INPUT_KINDS,
  OBSERVATION_KINDS,
  BROWSER_COMMAND_KINDS,
  NATIVE_FOCUS_OPERATIONS,
  ExecutorTargetError
};
