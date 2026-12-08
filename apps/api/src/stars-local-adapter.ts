import { createHash } from "node:crypto";
import type { IdentityContext } from "@cosmora/contracts";
import {
  StarsLocalRuntimeError,
  starsMissionDigest,
  type StarsActionExecutor,
  type StarsActionReceipt,
  type StarsActionRequest
} from "./stars-local-runtime.js";

/**
 * Desktop Stars integration seam (delivery 04).
 *
 * Turns a saved Stars mission node into a device/browser/Koscode task that can
 * be executed by the already-existing ComputerControlService, desktop bridge
 * or Koscode. This module owns provenance and accepted-result binding; shared
 * routes, permissions, transport and device leases stay with their owners.
 */

export type StarsMissionNode = {
  mission_id: string;
  node_id: string;
  agent_id: string;
  goal: string;
  version: number;
  /** Owner of the mission; never taken from the request body. */
  owner_id: string;
  project_id: string;
  kind?: "browser" | "computer" | "work" | "koscode";
};

export type StarsLocalTask = {
  node: StarsMissionNode;
  client_request_id: string;
  action: StarsActionRequest["action"];
  observation: StarsActionRequest["observation"];
  expected_holder?: string;
};

/** Server-owned node lookup: must resolve from saved mission state, never from
 * request payload. */
export type StarsNodeLookup = (
  missionId: string,
  nodeId: string
) => StarsMissionNode | null | Promise<StarsMissionNode | null>;

/** A real ComputerControl session bridge supplied by the integrator. */
export type StarsDeviceBridge = {
  mode: "real" | "fixture";
  /** Create or join a session for a Stars node; returns a session id and secret. */
  open(input: {
    owner: string;
    actor: string;
    project: string;
    node: StarsMissionNode;
    kind: StarsLocalTask["node"]["kind"];
    taskHash: string;
  }): Promise<{
    session_id: string;
    client_secret: string;
    observation: StarsActionRequest["observation"];
  }>;
  /** Execute one already-authorized action and return honest evidence. */
  execute(input: {
    session_id: string;
    request: StarsActionRequest;
  }): Promise<{ status: "executed" | "uncertain"; evidence: Record<string, unknown> }>;
  /** Revoke the session; must be idempotent. */
  revoke(sessionId: string): Promise<void>;
};

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Deterministic UUID-shaped id from a Stars node, stable across retries. */
const taskId = (value: unknown) => {
  const h = hash(value);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** Bind a Stars node to one local task without trusting client-supplied owner/
 * role/digest. The returned request can be enqueued only by StarsLocalRuntime. */
export async function bindStarsLocalTask(
  identity: IdentityContext,
  input: StarsLocalTask,
  lookup: StarsNodeLookup
): Promise<StarsActionRequest> {
  if (!UUID.test(input.client_request_id))
    throw new StarsLocalRuntimeError("STARS_RUNTIME_INVALID_ID", 400);
  const node = await lookup(input.node.mission_id, input.node.node_id);
  if (
    !node ||
    node.owner_id !== identity.owner_id ||
    node.agent_id !== input.node.agent_id ||
    node.goal !== input.node.goal ||
    node.version !== input.node.version ||
    node.project_id !== input.node.project_id
  )
    throw new StarsLocalRuntimeError("STARS_NODE_NOT_FOUND", 404);
  if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
    throw new StarsLocalRuntimeError("STARS_ACTOR_NOT_ALLOWED", 403);
  const mission_digest = starsMissionDigest({
    mission_id: node.mission_id,
    node_id: node.node_id,
    agent_id: node.agent_id,
    goal: node.goal
  });
  return {
    mission_id: node.mission_id,
    node_id: node.node_id,
    agent_id: node.agent_id,
    kind: node.kind ?? "computer",
    action: input.action,
    observation: input.observation,
    ...(input.expected_holder ? { expected_holder: input.expected_holder } : {}),
    request_id: input.client_request_id,
    mission_digest
  };
}

/** Create a Stars-backed device executor. All actions share the node's session;
 * credentials stay in the bridge and never enter receipts. */
export function createStarsDeviceExecutor(
  bridge: StarsDeviceBridge,
  identity: IdentityContext,
  node: StarsMissionNode,
  taskHash: string
): { executor: StarsActionExecutor; open: () => Promise<string>; revoke: () => Promise<void> } {
  let sessionId: string | null = null;
  let secret: string | null = null;
  return {
    executor: {
      mode: bridge.mode === "real" ? "real" : "fixture",
      execute(request, base) {
        if (!sessionId || !secret) throw new StarsLocalRuntimeError("STARS_SESSION_REQUIRED", 409);
        if (base.mission_id !== node.mission_id || base.node_id !== node.node_id)
          throw new StarsLocalRuntimeError("STARS_NODE_MISMATCH", 403);
        return bridge.execute({ session_id: sessionId, request });
      }
    },
    async open() {
      await Promise.resolve();
      const opened = await bridge.open({
        owner: identity.owner_id,
        actor: identity.actor_id,
        project: node.project_id,
        node,
        kind: node.kind,
        taskHash
      });
      sessionId = opened.session_id;
      secret = opened.client_secret;
      void secret; // never logged, never returned to the caller
      return opened.session_id;
    },
    async revoke() {
      await Promise.resolve();
      if (sessionId) await bridge.revoke(sessionId);
      sessionId = null;
      secret = null;
    }
  };
}

/** Accept a Stars result only when the exact node/version/observation chain is
 * still valid. Prevents an old device result from being applied after a task
 * change or lease transfer. */
export function verifyStarsLocalReceipt(
  receipt: StarsActionReceipt,
  node: StarsMissionNode,
  expectedRequestId: string
): { accepted: boolean; reason: string } {
  if (receipt.request_id !== expectedRequestId)
    return { accepted: false, reason: "STARS_REQUEST_MISMATCH" };
  if (receipt.mission_id !== node.mission_id || receipt.node_id !== node.node_id)
    return { accepted: false, reason: "STARS_NODE_MISMATCH" };
  if (receipt.mission_digest !== starsMissionDigest({ ...node }))
    return { accepted: false, reason: "STARS_MISSION_DIGEST_MISMATCH" };
  if (receipt.status !== "executed" || !receipt.evidence)
    return { accepted: false, reason: "STARS_RESULT_NOT_VERIFIED" };
  if (receipt.evidence.goal_verified !== true)
    return { accepted: false, reason: "STARS_GOAL_NOT_VERIFIED" };
  return { accepted: true, reason: "STARS_LOCAL_RESULT_ACCEPTED" };
}

/** Koscode task bridge: a Stars node can request a code change without giving
 * the model arbitrary shell access. The returned input is the exact shape of
 * a Koscode create request; the integrator posts it to the owned route. */
export function starsKoscodeTask(node: StarsMissionNode) {
  if (node.kind && node.kind !== "koscode")
    throw new StarsLocalRuntimeError("STARS_KIND_MISMATCH", 400);
  return {
    client_request_id: taskId(["stars-koscode", node.mission_id, node.node_id, node.version]),
    task: node.goal,
    base_branch: "main",
    provenance: {
      mission_id: node.mission_id,
      node_id: node.node_id,
      agent_id: node.agent_id,
      goal_sha256: hash(node.goal)
    }
  };
}
