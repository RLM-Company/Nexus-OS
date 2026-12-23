import type {
  OrganizationMeeting,
  OrganizationMessage,
  StarsOrganization
} from "@cosmora/contracts";
import { ManagerWorkConflict } from "@cosmora/db";

// Only describe the authors in the server-selected inbox/protocol. Never send
// account ids, the hierarchy itself, other assignments or their private profiles.
export function starsSenders(org: StarsOrganization, owner: string, receiverId: string) {
  const { assignments, participants } = org.configuration;
  const positions = new Map(assignments.map((a) => [a.id, a]));
  const receiver = positions.get(receiverId);
  const unavailable = () => new ManagerWorkConflict("ORGANIZATION_INBOX_UNAVAILABLE");
  if (!receiver) throw unavailable();

  // organizationAssignments has already checked this exact roster for cycles.
  const reportsTo = (positionId: string, managerId: string) => {
    let parent = positions.get(positionId)?.manager_assignment_id;
    while (parent) {
      if (parent === managerId) return true;
      parent = positions.get(parent)?.manager_assignment_id;
    }
    return false;
  };
  const agent = (assignmentId: string, participantId: string | undefined) => {
    const position = positions.get(assignmentId);
    const person = participants.find((p) => p.id === participantId);
    if (!position || person?.kind !== "agent" || position.participant_id !== person.id)
      throw unavailable();
    const relation = () => {
      if (person.id === receiver.participant_id) return "self";
      if (receiver.manager_assignment_id === position.id) return "direct_manager";
      if (position.manager_assignment_id === receiver.id) return "direct_report";
      if (reportsTo(receiver.id, position.id)) return "higher_manager";
      if (reportsTo(position.id, receiver.id)) return "indirect_report";
      return "peer";
    };
    return {
      kind: "agent",
      assignment_id: position.id,
      name: person.name,
      title: position.title,
      role: position.role,
      relation: relation()
    } as const;
  };
  const user = { kind: "user", role: "owner" } as const;
  const message = (m: OrganizationMessage) => {
    if (m.team_scope !== org.team_scope || m.organization_version !== org.version)
      throw unavailable();
    const a = m.author;
    if (a.kind !== "agent" && !(a.kind === "owner" && a.actor_id === owner)) throw unavailable();
    return {
      sequence: m.sequence,
      author: a.kind === "agent" ? agent(a.assignment_id, a.participant_id) : user,
      text: m.text,
      conversation: m.conversation
    };
  };
  const meeting = (snapshot: string) => {
    const context = JSON.parse(snapshot) as {
      agenda: string[];
      protocol: OrganizationMeeting["protocol"];
    };
    const protocol = context.protocol;
    return {
      ...context,
      protocol: {
        ...protocol,
        participants: protocol.participants.map((p) => {
          if (p.role === "moderator" && p.id === "owner-moderator") return { ...p, author: user };
          if (p.role !== "agent") return p;
          if (!p.id.startsWith("position:")) throw unavailable();
          return { ...p, author: agent(p.id.slice("position:".length), p.agent_id) };
        })
      }
    };
  };
  return { message, meeting };
}
