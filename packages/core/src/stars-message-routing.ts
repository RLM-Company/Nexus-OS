/** Routing authorization for personal agent dialogues and manager→executor
 * messages. A `from` field in a model request is data, not authority: the
 * sender identity is supplied by the trusted caller, and the recipient must be
 * reachable through the team hierarchy and project scope. */
import type { StarsOrgNode, StarsOrgSnapshot } from "./stars-hierarchy.js";

export class StarsRoutingError extends Error {
  constructor(readonly code: "UNKNOWN_SENDER" | "CROSS_PROJECT" | "CROSS_TEAM" | "NOT_AUTHORIZED") {
    super(code);
  }
}

export type StarsDialogueRequest = {
  from: string;
  to: string;
  text: string;
  project_id: string;
};

function activeNode(org: StarsOrgSnapshot, id: string): StarsOrgNode | null {
  return org.nodes.find((node) => node.id === id && node.status === "active") ?? null;
}

function inProject(node: StarsOrgNode, projectId: string): boolean {
  return node.project_ids.includes(projectId);
}

/** Manager→report, report→manager (reply), and peer executors within the same
 * management chain/project are permitted. A node in another team scope or
 * outside the project is a cross-delivery attempt, even if its id is known. */
export function authorizeStarsDialogue(
  org: StarsOrgSnapshot,
  request: StarsDialogueRequest
): StarsDialogueRequest {
  const sender = activeNode(org, request.from);
  const recipient = activeNode(org, request.to);
  if (!sender || !recipient) throw new StarsRoutingError("UNKNOWN_SENDER");
  // All nodes in one snapshot belong to org.team_scope by construction; an
  // org mismatch is a caller error, never a reason to deliver a message.
  if (!org.team_scope) throw new StarsRoutingError("CROSS_TEAM");
  if (!inProject(sender, request.project_id) || !inProject(recipient, request.project_id))
    throw new StarsRoutingError("CROSS_PROJECT");
  const chainOf = (node: StarsOrgNode): string[] => {
    const chain: string[] = [];
    let current = node.manager_id;
    while (current) {
      chain.push(current);
      current = activeNode(org, current)?.manager_id ?? null;
    }
    return chain;
  };
  const senderChain = chainOf(sender);
  const recipientChain = chainOf(recipient);
  const senderManagesRecipient = senderChain.includes(recipient.id);
  const recipientManagesSender = recipientChain.includes(sender.id);
  const commonManager = senderChain.some((id) => recipientChain.includes(id));
  if (!senderManagesRecipient && !recipientManagesSender && !commonManager)
    throw new StarsRoutingError("NOT_AUTHORIZED");
  return request;
}

/** Stable dedupe key for one dialogue message. Reuse after a reconnect replays
 * the same message; it never creates a second assignment. */
export function starsDialogueKey(request: StarsDialogueRequest): string {
  return `stars-dialogue:${request.project_id}:${request.from}:${request.to}:${request.text}`;
}
