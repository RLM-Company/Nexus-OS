import type { IdentityContext } from "@cosmora/contracts";
import type { IdentityStore } from "@cosmora/db";

/** Revalidate a privileged session without updating its activity timestamp.
 * The request identity alone is a snapshot, not an ongoing authorization.
 */
export function assertCustomOwnerSession(
  identity: IdentityContext,
  store: Pick<IdentityStore, "getSession" | "getActor"> | undefined,
  now = Date.now()
): void {
  if (
    !store ||
    identity.actor_kind !== "owner" ||
    identity.actor_id !== identity.owner_id ||
    identity.assurance !== "multi_factor" ||
    !Number.isFinite(now)
  )
    throw Error("CUSTOM_SESSION_CHANGED");
  const session = store.getSession(identity.session_id, identity.owner_id);
  const actor = store.getActor(identity.actor_id, identity.owner_id);
  if (
    !session ||
    session.owner_id !== identity.owner_id ||
    session.actor_id !== identity.actor_id ||
    session.session_id !== identity.session_id ||
    session.status !== "active" ||
    session.assurance !== "multi_factor" ||
    !actor ||
    actor.kind !== "owner" ||
    actor.status !== "active" ||
    !Number.isFinite(Date.parse(session.expires_at)) ||
    Date.parse(session.expires_at) <= now ||
    !Number.isFinite(Date.parse(identity.expires_at)) ||
    Date.parse(identity.expires_at) <= now
  )
    throw Error("CUSTOM_SESSION_CHANGED");
}
