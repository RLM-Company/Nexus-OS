import { createHash } from "node:crypto";
import {
  isStarsOrganizationScope,
  STARS_ORGANIZATION_PREFIX,
  type StarsOrganization,
  type StarsOrganizationInput
} from "@cosmora/contracts";
import type { DatabaseSync } from "node:sqlite";

/** Durable, versioned Stars team compositions. Each version is immutable;
 * history is kept so older missions resolve the roster they started with. */
export type StoredStarsOrg = {
  team_scope: string;
  version: number;
  nodes: Array<{
    id: string;
    role: string;
    manager_id: string | null;
    responsibility_zones: string[];
    project_ids: string[];
    status: "active" | "paused" | "removed";
    effective_from: string;
    agent_config?: {
      name?: string;
      instructions?: string;
      allowed_models?: string[];
      tools?: string[];
      skills?: string[];
      sources?: string[];
    };
  }>;
  checksum: string;
};
export class StarsOrgStoreConflict extends Error {
  constructor(readonly code: "STALE_VERSION" | "NOT_FOUND") {
    super(code);
  }
}
export class StarsOrganizationStoreError extends Error {
  constructor(
    readonly code: "OWNER_DATA_FENCED" | "STALE_VERSION" | "NOT_FOUND" | "REQUEST_CONFLICT"
  ) {
    super(code);
  }
}
export class StarsOrgStore {
  constructor(private readonly sqlite: DatabaseSync) {}

  current(teamScope: string, ownerId: string): StoredStarsOrg | null {
    if (isStarsOrganizationScope(teamScope)) return null;
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? ORDER BY version DESC LIMIT 1"
      )
      .get(teamScope, ownerId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredStarsOrg) : null;
  }

  version(teamScope: string, ownerId: string, version: number): StoredStarsOrg | null {
    if (isStarsOrganizationScope(teamScope)) return null;
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? AND version=?"
      )
      .get(teamScope, ownerId, version) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredStarsOrg) : null;
  }

  /** Save only the exact next version. A failed insert writes nothing. */
  save(next: StoredStarsOrg, ownerId: string, expectedVersion: number): StoredStarsOrg {
    if (isStarsOrganizationScope(next.team_scope)) throw new StarsOrgStoreConflict("STALE_VERSION");
    const current = this.current(next.team_scope, ownerId);
    if ((current?.version ?? 0) !== expectedVersion || next.version !== expectedVersion + 1)
      throw new StarsOrgStoreConflict("STALE_VERSION");
    const at = new Date().toISOString();
    this.sqlite
      .prepare(
        "INSERT INTO stars_org_snapshots(team_scope,owner_id,version,state_json,created_at) VALUES(?,?,?,?,?)"
      )
      .run(next.team_scope, ownerId, next.version, JSON.stringify(next), at);
    return next;
  }

  #checkOrganizationFence(ownerId: string): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(ownerId)
    )
      throw new StarsOrganizationStoreError("OWNER_DATA_FENCED");
  }

  #organizationTransaction<T>(ownerId: string, run: () => T): T {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.#checkOrganizationFence(ownerId);
      const result = run();
      this.sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  organization(teamScope: string, ownerId: string, version?: number): StarsOrganization | null {
    this.#checkOrganizationFence(ownerId);
    if (!isStarsOrganizationScope(teamScope)) return null;
    const row = (
      version === undefined
        ? this.sqlite
            .prepare(
              "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? ORDER BY version DESC LIMIT 1"
            )
            .get(teamScope, ownerId)
        : this.sqlite
            .prepare(
              "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? AND version=?"
            )
            .get(teamScope, ownerId, version)
    ) as { state_json: string } | undefined;
    if (!row) return null;
    const stored = JSON.parse(row.state_json) as StarsOrganization;
    if (stored.kind !== "organization_draft_v1" || stored.team_scope !== teamScope)
      throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
    return stored;
  }

  listOrganizations(ownerId: string, after = "") {
    this.#checkOrganizationFence(ownerId);
    const rows = this.sqlite
      .prepare(
        `SELECT s.team_scope, s.version,
        json_extract(s.state_json, '$.configuration.name') AS name,
        json_extract(s.state_json, '$.changed_at') AS changed_at
        FROM stars_org_snapshots s
        WHERE s.owner_id=? AND s.team_scope>? AND s.team_scope LIKE ?
          AND json_extract(s.state_json, '$.kind')='organization_draft_v1'
          AND s.version=(SELECT MAX(t.version) FROM stars_org_snapshots t
            WHERE t.owner_id=s.owner_id AND t.team_scope=s.team_scope)
        ORDER BY s.team_scope LIMIT 101`
      )
      .all(ownerId, after, STARS_ORGANIZATION_PREFIX + "%") as Array<{
      team_scope: string;
      version: number;
      name: string;
      changed_at: string;
    }>;
    const items = rows.slice(0, 100);
    return { items, next_cursor: rows.length > 100 ? items.at(-1)!.team_scope : null };
  }

  createOrganization(
    ownerId: string,
    actorId: string,
    clientRequestId: string,
    configuration: StarsOrganizationInput
  ): StarsOrganization {
    const teamScope =
      STARS_ORGANIZATION_PREFIX +
      createHash("sha256")
        .update(JSON.stringify([ownerId, clientRequestId]))
        .digest("hex");
    return this.#organizationTransaction(ownerId, () => {
      const first = this.organization(teamScope, ownerId, 1);
      if (first) {
        if (JSON.stringify(first.configuration) !== JSON.stringify(configuration))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return first;
      }
      return this.#insertOrganization(teamScope, ownerId, actorId, 1, configuration);
    });
  }

  replaceOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    expectedVersion: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"]
  ): StarsOrganization {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (current.version !== expectedVersion)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      return this.#insertOrganization(
        teamScope,
        ownerId,
        actorId,
        expectedVersion + 1,
        configuration,
        receipt
      );
    });
  }

  #insertOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    version: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"]
  ): StarsOrganization {
    const next: StarsOrganization = {
      kind: "organization_draft_v1",
      team_scope: teamScope,
      version,
      configuration,
      changed_by: actorId,
      changed_at: new Date().toISOString(),
      ...(receipt ? { management_receipt: receipt } : {})
    };
    this.sqlite
      .prepare(
        "INSERT INTO stars_org_snapshots(team_scope,owner_id,version,state_json,created_at) VALUES(?,?,?,?,?)"
      )
      .run(teamScope, ownerId, version, JSON.stringify(next), next.changed_at);
    return next;
  }
}
