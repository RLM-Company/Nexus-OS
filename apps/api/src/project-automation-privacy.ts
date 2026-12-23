import type { DatabaseSync } from "node:sqlite";
import type { PrivacyAdapter, PrivacySection } from "./account-settings/privacy/coordinator.js";
import { automationTransaction } from "@cosmora/db";

const starsTables = [
  "scheduled_task_occurrences",
  "scheduled_dispatches",
  "stars_missions",
  "stars_team_canvas",
  "stars_organization_messages",
  "stars_organization_task_plans",
  "stars_organization_meetings",
  "stars_organization_memory_grants",
  "stars_organization_memory",
  "stars_proactive_rules",
  "stars_watch",
  "stars_org_snapshots"
] as const;

export class ProjectAutomationPrivacy implements PrivacyAdapter {
  readonly id = "project-automation";
  constructor(
    private readonly sql: DatabaseSync,
    private readonly drain?: (owner: string) => Promise<void>
  ) {}
  private fence(owner: string, state: string, epoch?: number): void {
    const current = this.sql
      .prepare("SELECT state,epoch FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner) as { state: string; epoch: number } | undefined;
    if (current?.state !== state || (epoch !== undefined && current.epoch !== epoch))
      throw Error("AUTOMATION_PRIVACY_FENCE_REQUIRED");
  }
  async quiesce(owner: string, epoch: number): Promise<{ drained: true; fence_epoch: number }> {
    this.fence(owner, "quiescing", epoch);
    await this.drain?.(owner);
    this.fence(owner, "quiescing", epoch);
    return { drained: true, fence_epoch: epoch };
  }
  export(owner: string): Promise<PrivacySection> {
    this.fence(owner, "quiescing");
    const records = this.sql
      .prepare(
        "SELECT * FROM kosmora_automation_records WHERE owner_id=? ORDER BY project_id,kind,created_at,id"
      )
      .all(owner);
    const stars = Object.fromEntries(
      starsTables.map((table) => [
        table,
        this.sql.prepare(`SELECT * FROM ${table} WHERE owner_id=? ORDER BY rowid`).all(owner)
      ])
    );
    return Promise.resolve({
      records: {
        automation: records,
        ...stars,
        stars_organization_members: this.sql
          .prepare(
            "SELECT * FROM stars_organization_members WHERE owner_id=? OR account_id=? ORDER BY id"
          )
          .all(owner, owner)
      },
      originals: [],
      complete: true
    });
  }
  delete(owner: string, epoch: number): Promise<{ deleted_records: number }> {
    return Promise.resolve(
      automationTransaction(this.sql, () => {
        this.fence(owner, "deleting", epoch);
        const memberships = Number(
          this.sql
            .prepare("DELETE FROM stars_organization_members WHERE owner_id=? OR account_id=?")
            .run(owner, owner).changes
        );
        const count = (["kosmora_automation_records", ...starsTables] as const).reduce(
          (sum, table) =>
            sum +
            Number(this.sql.prepare(`DELETE FROM ${table} WHERE owner_id=?`).run(owner).changes),
          0
        );
        return { deleted_records: count + memberships };
      })
    );
  }
}
