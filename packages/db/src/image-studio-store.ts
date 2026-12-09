import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  isValidChatAttachments,
  type ChatImageAttachment
} from "@cosmora/contracts/chat-attachments";

export type StudioReference = {
  id: string;
  name: string;
  mime: "image/png" | "image/jpeg";
  sha256: string;
  size_bytes: number;
  created_at: string;
};
export const STUDIO_LOCKS = [
  "face",
  "hair",
  "body",
  "clothes",
  "palette",
  "style",
  "logo",
  "product"
] as const;
export type StudioLock = (typeof STUDIO_LOCKS)[number];
export type StudioProfileInput = {
  name: string;
  kind: "character" | "style" | "brand";
  description: string;
  locks: StudioLock[];
  reference_ids: string[];
};
export type StudioProfile = StudioProfileInput & {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
};
export type StudioCollection = {
  id: string;
  name: string;
  job_ids: string[];
  version: number;
  created_at: string;
  updated_at: string;
};
export class ImageStudioError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "INVALID_STUDIO_INPUT"
      | "CONFLICT"
      | "LIMIT_EXCEEDED"
      | "OWNER_DATA_FENCED"
      | "REFERENCE_IN_USE"
  ) {
    super(code);
  }
}
const columns = "id,name,mime,sha256,size_bytes,created_at";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const uuid = (value: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(value);
export function parseStudioProfile(input: unknown): StudioProfileInput {
  const fail = (): never => {
    throw new ImageStudioError("INVALID_STUDIO_INPUT");
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail();
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== 5 ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    value.name.length > 100 ||
    typeof value.description !== "string" ||
    !value.description.trim() ||
    value.description.length > 800 ||
    (value.kind !== "character" && value.kind !== "style" && value.kind !== "brand") ||
    !Array.isArray(value.locks) ||
    value.locks.length < 1 ||
    value.locks.length > STUDIO_LOCKS.length ||
    value.locks.some(
      (lock: unknown) => typeof lock !== "string" || !STUDIO_LOCKS.includes(lock as StudioLock)
    ) ||
    new Set(value.locks).size !== value.locks.length ||
    !Array.isArray(value.reference_ids) ||
    value.reference_ids.length < 1 ||
    value.reference_ids.length > 2 ||
    value.reference_ids.some((id: unknown) => typeof id !== "string" || !uuid(id)) ||
    new Set(value.reference_ids).size !== value.reference_ids.length ||
    [value.name, value.description].some((text) =>
      Array.from(text).some(
        (c) =>
          c.charCodeAt(0) === 127 ||
          (c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0)))
      )
    )
  )
    return fail();
  return {
    name: value.name.trim(),
    kind: value.kind,
    description: value.description.trim(),
    locks: value.locks as StudioLock[],
    reference_ids: value.reference_ids as string[]
  };
}

const isArray = (value: unknown): boolean => Array.isArray(value);

export class ImageStudioStore {
  constructor(private readonly sql: DatabaseSync) {}
  private active(owner: string) {
    if (!owner.trim()) throw new ImageStudioError("INVALID_STUDIO_INPUT");
    if (
      this.sql
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner)
    )
      throw new ImageStudioError("OWNER_DATA_FENCED");
  }
  private transaction<T>(owner: string, operation: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      this.active(owner);
      const result = operation();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
  references(owner: string): StudioReference[] {
    return this.sql
      .prepare(
        `SELECT ${columns} FROM image_studio_references WHERE owner_id=? ORDER BY created_at,id`
      )
      .all(owner) as unknown as StudioReference[];
  }
  reference(owner: string, id: string): { reference: StudioReference; bytes: Buffer } {
    const row = this.sql
      .prepare(`SELECT ${columns},bytes FROM image_studio_references WHERE owner_id=? AND id=?`)
      .get(owner, id) as (StudioReference & { bytes: Uint8Array }) | undefined;
    if (!row) throw new ImageStudioError("NOT_FOUND");
    const { bytes, ...reference } = row;
    const buffer = Buffer.from(bytes);
    if (buffer.length !== reference.size_bytes || hash(buffer) !== reference.sha256)
      throw new ImageStudioError("INVALID_STUDIO_INPUT");
    return { reference, bytes: buffer };
  }
  addReference(owner: string, image: ChatImageAttachment): StudioReference {
    if (!isValidChatAttachments([image])) throw new ImageStudioError("INVALID_STUDIO_INPUT");
    const bytes = Buffer.from(image.data_base64, "base64");
    const digest = hash(bytes);
    return this.transaction(owner, () => {
      const existing = this.sql
        .prepare("SELECT id FROM image_studio_references WHERE owner_id=? AND sha256=?")
        .get(owner, digest) as { id: string } | undefined;
      if (existing) return this.reference(owner, existing.id).reference;
      const usage = this.sql
        .prepare(
          "SELECT COUNT(*) AS n,COALESCE(SUM(size_bytes),0) AS bytes FROM image_studio_references WHERE owner_id=?"
        )
        .get(owner)!;
      if (Number(usage.n) >= 48 || Number(usage.bytes) + bytes.length > 24_000_000)
        throw new ImageStudioError("LIMIT_EXCEEDED");
      const id = randomUUID();
      this.sql
        .prepare(
          "INSERT INTO image_studio_references(id,owner_id,name,mime,sha256,size_bytes,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          id,
          owner,
          image.name,
          image.media_type,
          digest,
          bytes.length,
          bytes,
          new Date().toISOString()
        );
      return this.reference(owner, id).reference;
    });
  }
  deleteReference(owner: string, id: string): void {
    this.transaction(owner, () => {
      this.reference(owner, id);
      if (
        this.sql
          .prepare(
            "SELECT 1 FROM image_studio_profile_references WHERE owner_id=? AND reference_id=?"
          )
          .get(owner, id)
      )
        throw new ImageStudioError("REFERENCE_IN_USE");
      this.sql
        .prepare("DELETE FROM image_studio_references WHERE owner_id=? AND id=?")
        .run(owner, id);
    });
  }
  profile(owner: string, id: string): StudioProfile {
    const row = this.sql
      .prepare(
        "SELECT id,name,kind,description,locks_json,version,created_at,updated_at FROM image_studio_profiles WHERE owner_id=? AND id=?"
      )
      .get(owner, id) as
      (Omit<StudioProfile, "locks" | "reference_ids"> & { locks_json: string }) | undefined;
    if (!row) throw new ImageStudioError("NOT_FOUND");
    const { locks_json, ...metadata } = row;
    const reference_ids = (
      this.sql
        .prepare(
          "SELECT reference_id FROM image_studio_profile_references WHERE owner_id=? AND profile_id=? ORDER BY position"
        )
        .all(owner, id) as { reference_id: string }[]
    ).map((entry) => entry.reference_id);
    const input = parseStudioProfile({
      name: row.name,
      kind: row.kind,
      description: row.description,
      locks: JSON.parse(locks_json) as unknown,
      reference_ids
    });
    return { ...metadata, ...input };
  }
  profiles(owner: string): StudioProfile[] {
    const ids = this.sql
      .prepare("SELECT id FROM image_studio_profiles WHERE owner_id=? ORDER BY updated_at DESC,id")
      .all(owner) as { id: string }[];
    return ids.map(({ id }) => this.profile(owner, id));
  }
  saveProfile(owner: string, id: string | null, version: number, input: unknown): StudioProfile {
    const data = parseStudioProfile(input);
    return this.transaction(owner, () => {
      for (const reference of data.reference_ids) this.reference(owner, reference);
      const now = new Date().toISOString();
      const profileId = id ?? randomUUID();
      if (id) {
        const previous = this.profile(owner, id);
        if (previous.version !== version) throw new ImageStudioError("CONFLICT");
        this.sql
          .prepare(
            "UPDATE image_studio_profiles SET kind=?,name=?,description=?,locks_json=?,version=?,updated_at=? WHERE owner_id=? AND id=? AND version=?"
          )
          .run(
            data.kind,
            data.name,
            data.description,
            JSON.stringify(data.locks),
            version + 1,
            now,
            owner,
            id,
            version
          );
        this.sql
          .prepare("DELETE FROM image_studio_profile_references WHERE owner_id=? AND profile_id=?")
          .run(owner, id);
      } else {
        if (version !== 0) throw new ImageStudioError("CONFLICT");
        if (this.profiles(owner).length >= 40) throw new ImageStudioError("LIMIT_EXCEEDED");
        this.sql
          .prepare(
            "INSERT INTO image_studio_profiles(id,owner_id,kind,name,description,locks_json,version,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)"
          )
          .run(
            profileId,
            owner,
            data.kind,
            data.name,
            data.description,
            JSON.stringify(data.locks),
            now,
            now
          );
      }
      data.reference_ids.forEach((reference, index) =>
        this.sql
          .prepare(
            "INSERT INTO image_studio_profile_references(profile_id,owner_id,reference_id,position) VALUES(?,?,?,?)"
          )
          .run(profileId, owner, reference, index)
      );
      return this.profile(owner, profileId);
    });
  }
  deleteProfile(owner: string, id: string, version: number): void {
    this.transaction(owner, () => {
      if (this.profile(owner, id).version !== version) throw new ImageStudioError("CONFLICT");
      this.sql
        .prepare("DELETE FROM image_studio_profiles WHERE owner_id=? AND id=?")
        .run(owner, id);
    });
  }
  resolve(owner: string, id: string, version: number) {
    this.active(owner);
    const profile = this.profile(owner, id);
    if (profile.version !== version) throw new ImageStudioError("CONFLICT");
    const references: ChatImageAttachment[] = profile.reference_ids.map((referenceId) => {
      const { reference, bytes } = this.reference(owner, referenceId);
      return {
        kind: "image",
        name: reference.name,
        media_type: reference.mime,
        data_base64: bytes.toString("base64")
      };
    });
    return { profile, references };
  }
  collections(owner: string): StudioCollection[] {
    const rows = this.sql
      .prepare(
        "SELECT id,name,job_ids_json,version,created_at,updated_at FROM image_studio_collections WHERE owner_id=? ORDER BY updated_at DESC,id"
      )
      .all(owner) as (Omit<StudioCollection, "job_ids"> & { job_ids_json: string })[];
    return rows.map(({ job_ids_json, ...row }) => {
      const ids: unknown = JSON.parse(job_ids_json);
      if (
        !Array.isArray(ids) ||
        ids.length > 100 ||
        ids.some((id: unknown) => typeof id !== "string" || !uuid(id)) ||
        new Set(ids).size !== ids.length
      )
        throw new ImageStudioError("INVALID_STUDIO_INPUT");
      return { ...row, job_ids: ids as string[] };
    });
  }
  saveCollection(
    owner: string,
    id: string | null,
    version: number,
    name: string,
    jobIds: readonly string[],
    verify: (jobId: string) => boolean
  ): StudioCollection {
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      Array.from(name).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
      !isArray(jobIds) ||
      jobIds.length > 100 ||
      jobIds.some((job) => typeof job !== "string" || !uuid(job)) ||
      new Set(jobIds).size !== jobIds.length
    )
      throw new ImageStudioError("INVALID_STUDIO_INPUT");
    return this.transaction(owner, () => {
      const rows = this.collections(owner);
      if (jobIds.some((job) => !verify(job))) throw new ImageStudioError("NOT_FOUND");
      const now = new Date().toISOString();
      const collectionId = id ?? randomUUID();
      if (id) {
        const previous = rows.find((item) => item.id === id);
        if (!previous) throw new ImageStudioError("NOT_FOUND");
        if (previous.version !== version) throw new ImageStudioError("CONFLICT");
        this.sql
          .prepare(
            "UPDATE image_studio_collections SET name=?,job_ids_json=?,version=?,updated_at=? WHERE owner_id=? AND id=? AND version=?"
          )
          .run(name.trim(), JSON.stringify(jobIds), version + 1, now, owner, id, version);
      } else {
        if (version !== 0) throw new ImageStudioError("CONFLICT");
        if (rows.length >= 40) throw new ImageStudioError("LIMIT_EXCEEDED");
        this.sql
          .prepare(
            "INSERT INTO image_studio_collections(id,owner_id,name,job_ids_json,version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)"
          )
          .run(collectionId, owner, name.trim(), JSON.stringify(jobIds), now, now);
      }
      return this.collections(owner).find((item) => item.id === collectionId)!;
    });
  }
  deleteCollection(owner: string, id: string, version: number): void {
    this.transaction(owner, () => {
      const previous = this.collections(owner).find((item) => item.id === id);
      if (!previous) throw new ImageStudioError("NOT_FOUND");
      if (previous.version !== version) throw new ImageStudioError("CONFLICT");
      this.sql
        .prepare("DELETE FROM image_studio_collections WHERE owner_id=? AND id=?")
        .run(owner, id);
    });
  }
  purge(owner: string, epoch: number): number {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      if (
        !this.sql
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND epoch=? AND state='deleting'"
          )
          .get(owner, epoch)
      )
        throw new ImageStudioError("OWNER_DATA_FENCED");
      const collections = this.sql
        .prepare("DELETE FROM image_studio_collections WHERE owner_id=?")
        .run(owner);
      const links = this.sql
        .prepare("DELETE FROM image_studio_profile_references WHERE owner_id=?")
        .run(owner);
      const profiles = this.sql
        .prepare("DELETE FROM image_studio_profiles WHERE owner_id=?")
        .run(owner);
      const refs = this.sql
        .prepare("DELETE FROM image_studio_references WHERE owner_id=?")
        .run(owner);
      this.sql.exec("COMMIT");
      return (
        Number(collections.changes) +
        Number(links.changes) +
        Number(profiles.changes) +
        Number(refs.changes)
      );
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
}
