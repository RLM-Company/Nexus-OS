import type { IdentityContext } from "@cosmora/contracts";
import {
  MembershipError,
  type ProjectMembershipStore,
  type StarsMissionStore,
  type StoredStarsMission
} from "@cosmora/db";
import { projectAccess } from "./project-access.js";

export type StarsProjectSharing = { enabled: boolean; graph_id: string };
export type StarsNodeMessage = {
  id: string;
  node_id: string;
  graph_version: number;
  author_id: string;
  text: string;
  created_at: string;
};

export function starsSharing(mission: StoredStarsMission) {
  return mission.project_sharing as StarsProjectSharing | undefined;
}

export function starsNodeMessages(mission: StoredStarsMission) {
  return (mission.node_messages as StarsNodeMessage[] | undefined) ?? [];
}

export function starsProjectAccess(
  store: StarsMissionStore,
  membership: ProjectMembershipStore | undefined,
  identity: IdentityContext
) {
  const account = identity.owner_id;
  // Account membership never grants a delegated service identity this access.
  const projects =
    identity.actor_kind === "owner" && identity.actor_id === account && membership
      ? sharedProjects(membership, account)
      : [];

  return projects.flatMap(({ id }) => {
    const access = projectAccess(membership, id, account);
    if (!access || access.role === "owner") return [];
    return store.listPublished(access.ownerId, id).map((mission) => ({
      ...access,
      role: access.role as "viewer" | "editor",
      mission
    }));
  });
}

function sharedProjects(membership: ProjectMembershipStore, account: string) {
  try {
    return membership.sharedWith(account);
  } catch (error) {
    if (error instanceof MembershipError && error.code === "OWNER_DATA_FENCED") return [];
    throw error;
  }
}
