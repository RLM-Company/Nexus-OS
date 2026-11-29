import type { DatabaseSync } from "node:sqlite";
import type { MeetingStore } from "@cosmora/db";
import type { PrivacyAdapter } from "./account-settings/privacy/coordinator.js";

export function meetingPrivacy(db: DatabaseSync, store: MeetingStore): PrivacyAdapter {
  function assertFence(ownerId: string, epoch: number, deleting: boolean) {
    const row = db
      .prepare("SELECT state, epoch FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(ownerId) as { state: string; epoch: number } | undefined;
    if (
      !row ||
      row.epoch !== epoch ||
      (row.state !== "deleting" && (deleting || row.state !== "quiescing"))
    )
      throw Error("OWNER_DATA_FENCED");
  }
  return {
    id: "meetings",
    quiesce(ownerId, epoch) {
      assertFence(ownerId, epoch, false);
      return Promise.resolve({ drained: true, fence_epoch: epoch });
    },
    export(ownerId) {
      return Promise.resolve({
        records: { meetings: store.list(ownerId) },
        originals: [],
        complete: true
      });
    },
    readBinary() {
      return Promise.resolve(null);
    },
    delete(ownerId, epoch) {
      assertFence(ownerId, epoch, true);
      return Promise.resolve({
        deleted_records: Number(
          db.prepare("DELETE FROM meetings WHERE owner_id=?").run(ownerId).changes
        )
      });
    }
  };
}
