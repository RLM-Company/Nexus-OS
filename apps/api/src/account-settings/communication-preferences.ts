import type { DatabaseSync } from "node:sqlite";

export type CommunicationUpdate = {
  expected_version: number;
  adaptive: boolean;
  address: "auto" | "informal" | "formal";
  tone:
    | "auto"
    | "neutral"
    | "friendly"
    | "professional"
    | "direct"
    | "analytic"
    | "creative"
    | "ironic";
  emoji: "auto" | "none" | "moderate";
  structure: "auto" | "prose" | "structured";
};
export type CommunicationPreferences = Omit<CommunicationUpdate, "expected_version"> & {
  version: number;
};

const defaults: CommunicationPreferences = {
  version: 0,
  adaptive: true,
  address: "auto",
  tone: "auto",
  emoji: "auto",
  structure: "auto"
};

export class CommunicationConflict extends Error {}

export function communicationPreferences(sqlite: DatabaseSync, owner: string) {
  const row = sqlite
    .prepare(
      "SELECT version,adaptive,address,tone,emoji,structure FROM kosmora_communication_preferences WHERE owner_id=?"
    )
    .get(owner) as (Omit<CommunicationPreferences, "adaptive"> & { adaptive: number }) | undefined;
  return row ? { ...row, adaptive: row.adaptive === 1 } : { ...defaults };
}

export function updateCommunication(
  sqlite: DatabaseSync,
  owner: string,
  input: CommunicationUpdate
): CommunicationPreferences {
  if (
    !Number.isSafeInteger(input.expected_version) ||
    input.expected_version < 0 ||
    input.expected_version >= Number.MAX_SAFE_INTEGER ||
    typeof input.adaptive !== "boolean" ||
    !["auto", "informal", "formal"].includes(input.address) ||
    ![
      "auto",
      "neutral",
      "friendly",
      "professional",
      "direct",
      "analytic",
      "creative",
      "ironic"
    ].includes(input.tone) ||
    !["auto", "none", "moderate"].includes(input.emoji) ||
    !["auto", "prose", "structured"].includes(input.structure)
  )
    throw new Error("INVALID_COMMUNICATION_PREFERENCES");
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    if (
      sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner)
    )
      throw new CommunicationConflict("OWNER_DATA_FENCED");
    const current = communicationPreferences(sqlite, owner);
    if (current.version !== input.expected_version)
      throw new CommunicationConflict("COMMUNICATION_VERSION_CHANGED");
    sqlite
      .prepare(
        `INSERT INTO kosmora_communication_preferences(owner_id,version,adaptive,address,tone,emoji,structure)
         VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET
         version=excluded.version,adaptive=excluded.adaptive,address=excluded.address,
         tone=excluded.tone,emoji=excluded.emoji,structure=excluded.structure`
      )
      .run(
        owner,
        current.version + 1,
        Number(input.adaptive),
        input.address,
        input.tone,
        input.emoji,
        input.structure
      );
    const saved = communicationPreferences(sqlite, owner);
    sqlite.exec("COMMIT");
    return saved;
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}
