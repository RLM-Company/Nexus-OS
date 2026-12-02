export const meetingStarsDraftKey = "kosmora:meeting-stars-draft:v1";

export type MeetingStarsDraft = {
  meetingId: string;
  projectId: string;
  taskIndex: number;
};

export function readMeetingStarsDraft(): MeetingStarsDraft | null {
  try {
    const raw = sessionStorage.getItem(meetingStarsDraftKey);
    if (!raw) return null;
    sessionStorage.removeItem(meetingStarsDraftKey);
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
