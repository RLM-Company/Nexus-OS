/** Delivery authorization for Stars node messages. A message stored on behalf
 * of one author must never be applicable by a different actor: the `from`/
 * `author_id` supplied in a request is data, not authority. This pure guard
 * decides whether an actor may apply a specific message to a mission node. */
export type StarsDeliveryActor = {
  owner_id: string;
  actor_id: string;
  actor_kind: "owner" | "editor" | "viewer" | "service";
};
export type StarsDeliverableMessage = {
  id: string;
  author_id: string;
  node_id: string;
  text: string;
};

export class StarsDeliveryError extends Error {
  constructor(readonly code: "CROSS_DELIVERY" | "NOT_AUTHORIZED" | "INVALID_MESSAGE") {
    super(code);
  }
}

/** The author may always apply their own message. The mission owner may apply
 * a stored message from an agent they manage; a delegated editor may only
 * apply their own message. Nobody else can act on a supplied author_id. */
export function authorizeMessageApply(input: {
  actor: StarsDeliveryActor;
  message: StarsDeliverableMessage | null | undefined;
  missionOwnerId: string;
  allowedAgentIds: readonly string[];
}): StarsDeliverableMessage {
  const { actor, message, missionOwnerId, allowedAgentIds } = input;
  if (!message || !message.id || !message.author_id || !message.node_id || !message.text)
    throw new StarsDeliveryError("INVALID_MESSAGE");
  const isOwner = actor.actor_kind === "owner" && actor.actor_id === actor.owner_id;
  if (actor.actor_id === message.author_id) return message;
  if (isOwner && actor.owner_id === missionOwnerId && allowedAgentIds.includes(message.author_id))
    return message;
  throw new StarsDeliveryError(
    actor.actor_id === message.author_id ? "NOT_AUTHORIZED" : "CROSS_DELIVERY"
  );
}

/** A message request id may only be reused by the same author with the same
 * payload; a different author reusing the id is a cross-delivery attempt. */
export function assertMessageRequestOwnership(input: {
  requestId: string;
  authorId: string;
  previous: StarsDeliverableMessage | null | undefined;
}): void {
  const { previous, authorId } = input;
  if (!previous) return;
  if (previous.author_id !== authorId || previous.id !== input.requestId)
    throw new StarsDeliveryError("CROSS_DELIVERY");
}
