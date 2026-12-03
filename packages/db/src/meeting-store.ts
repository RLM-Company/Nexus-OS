import type { DatabaseSync } from "node:sqlite";

/** Durable meetings. State lives as a JSON blob matching the pure core model;
 * owner and id are indexed. Access control stays owner-scoped here; capability
 * checks remain in the pure core layer. */
export type StoredMeeting = {
  id: string;
  title: string;
  purpose?: "transcription" | "minutes" | "follow_up";
  status: string;
  participants: Array<{
    id: string;
    role: string;
    capabilities: string[];
  }>;
  transcript: Array<{
    participant_id: string;
    capability: string;
    text: string;
    at: string;
    recording?: { job_id: string; sha256: string };
  }>;
  tasks: Array<{ from: string; text: string; at: string }>;
  minutes: Array<{ at: string; kind: string; text: string }>;
  version: number;
};
export class MeetingStoreConflict extends Error {
  constructor(readonly code: "STALE_VERSION" | "NOT_FOUND" | "DUPLICATE") {
    super(code);
  }
}
export class MeetingStore {
  constructor(private readonly sqlite: DatabaseSync) {}

  get(meetingId: string, ownerId: string): StoredMeeting | null {
    const row = this.sqlite
      .prepare("SELECT state_json FROM meetings WHERE id=? AND owner_id=?")
      .get(meetingId, ownerId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredMeeting) : null;
  }

  list(ownerId: string): StoredMeeting[] {
    return (
      this.sqlite
        .prepare("SELECT state_json FROM meetings WHERE owner_id=? ORDER BY updated_at DESC")
        .all(ownerId) as { state_json: string }[]
    ).map((row) => JSON.parse(row.state_json) as StoredMeeting);
  }

  /** Create is idempotent by id: a duplicate with different content is a conflict. */
  create(meeting: StoredMeeting, ownerId: string): StoredMeeting {
    if (this.get(meeting.id, ownerId)) throw new MeetingStoreConflict("DUPLICATE");
    const at = new Date().toISOString();
    const stored = { ...meeting, version: 1 };
    this.sqlite
      .prepare(
        "INSERT INTO meetings(id,owner_id,title,version,state_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)"
      )
      .run(meeting.id, ownerId, meeting.title, 1, JSON.stringify(stored), at, at);
    return stored;
  }

  /** CAS by version: a stale write is rejected before any mutation. */
  save(next: StoredMeeting, ownerId: string, expectedVersion: number): StoredMeeting {
    const current = this.get(next.id, ownerId);
    if (!current) throw new MeetingStoreConflict("NOT_FOUND");
    if (expectedVersion !== current.version) throw new MeetingStoreConflict("STALE_VERSION");
    const at = new Date().toISOString();
    const stored = { ...next, version: current.version + 1 };
    const result = this.sqlite
      .prepare(
        "UPDATE meetings SET state_json=?, version=?, updated_at=? WHERE id=? AND owner_id=? AND version=?"
      )
      .run(JSON.stringify(stored), current.version + 1, at, next.id, ownerId, expectedVersion);
    if (!result.changes) throw new MeetingStoreConflict("STALE_VERSION");
    return stored;
  }
}
