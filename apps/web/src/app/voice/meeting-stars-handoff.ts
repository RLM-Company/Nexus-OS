export const meetingStarsDraftKey = "kosmora:meeting-stars-draft:v1";

export type MeetingStarsDraft = {
  meetingId: string;
  projectId: string;
  taskIndex: number;
};

export function writeMeetingStarsDraft(draft: MeetingStarsDraft): boolean {
  try {
    const raw = JSON.stringify(draft);
    sessionStorage.setItem(meetingStarsDraftKey, raw);
    // A reload clears sessionStorage; the handoff must survive it until read.
    localStorage.setItem(meetingStarsDraftKey, raw);
    return true;
  } catch {
    return false;
  }
}

function parse(raw: string | null): MeetingStarsDraft | null {
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw) as Partial<MeetingStarsDraft> | null;
    if (
      !draft ||
      typeof draft.meetingId !== "string" ||
      !/^meeting-[a-f0-9]{64}$/u.test(draft.meetingId) ||
      typeof draft.projectId !== "string" ||
      !draft.projectId ||
      draft.projectId.length > 120 ||
      typeof draft.taskIndex !== "number" ||
      !Number.isSafeInteger(draft.taskIndex) ||
      draft.taskIndex < 0
    )
      return null;
    return { meetingId: draft.meetingId, projectId: draft.projectId, taskIndex: draft.taskIndex };
  } catch {
    return null;
  }
}

export function readMeetingStarsDraft(): MeetingStarsDraft | null {
  try {
    // Session copy wins; persistent copy is a restart-safe fallback.
    const raw = sessionStorage.getItem(meetingStarsDraftKey);
    const persistent = localStorage.getItem(meetingStarsDraftKey);
    const draft = parse(raw) ?? parse(persistent);
    sessionStorage.removeItem(meetingStarsDraftKey);
    localStorage.removeItem(meetingStarsDraftKey);
    return draft;
  } catch {
    return null;
  }
}
