import type { OrganizationMessage, StarsOrganization } from "@cosmora/contracts";
export type ChatRoom =
  | { kind: "all" }
  | { kind: "agent"; id: string; assignmentId?: string }
  | { kind: "pair"; from: string; to: string };

export function workLink(project: string, work: string) {
  return "/?project=" + encodeURIComponent(project) + "&view=plan&work=" + encodeURIComponent(work);
}

export function roomMessages(
  messages: OrganizationMessage[],
  room: ChatRoom,
  organization: StarsOrganization
) {
  const principal = (id: string) =>
    organization.configuration.assignments.find((a) => a.id === id)?.participant_id;
  return messages.filter((m) => {
    if (room.kind === "all") return m.target.kind === "broadcast";
    const author = m.author.kind === "agent" ? m.author.participant_id : null;
    const recipients = m.recipients.map((r) => r.participant_id ?? principal(r.assignment_id));
    if (room.kind === "agent")
      return (
        m.target.kind === "direct" &&
        ((!author && recipients.length === 1 && recipients[0] === room.id) ||
          (author === room.id && recipients.every((id) => id === room.id)))
      );
    return (
      (m.target.kind === "direct" && author === room.from && recipients.includes(room.to)) ||
      (m.target.kind === "direct" && author === room.to && recipients.includes(room.from)) ||
      (!author &&
        m.target.kind === "group" &&
        recipients.length === 2 &&
        recipients.includes(room.from) &&
        recipients.includes(room.to))
    );
  });
}
