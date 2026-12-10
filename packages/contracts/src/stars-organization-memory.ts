import { Type, type Static } from "typebox";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 });
export const OrganizationMemoryScopeSchema = Type.Union([
  Type.Object({ kind: Type.Literal("organization") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("department"), department_id: Id },
    { additionalProperties: false }
  ),
  Type.Object(
    { kind: Type.Literal("assignment"), assignment_id: Id },
    { additionalProperties: false }
  )
]);
const fields = {
  kind: Type.Union([
    Type.Literal("fact"),
    Type.Literal("decision"),
    Type.Literal("constraint"),
    Type.Literal("hypothesis"),
    Type.Literal("preference")
  ]),
  title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
  content: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
  shared_membership_ids: Type.Array(Type.String({ pattern: "^[a-f0-9-]{36}$" }), {
    maxItems: 32,
    uniqueItems: true
  }),
  expected_organization_version: Version
};
export const OrganizationMemoryCreateSchema = Type.Object(
  {
    ...fields,
    client_request_id: Id,
    scope: OrganizationMemoryScopeSchema
  },
  { additionalProperties: false }
);
export const OrganizationMemoryUpdateSchema = Type.Object(
  {
    ...fields,
    expected_version: Version
  },
  { additionalProperties: false }
);
export const OrganizationMemoryDeleteSchema = Type.Object(
  {
    expected_version: Version,
    expected_organization_version: Version
  },
  { additionalProperties: false }
);
export type OrganizationMemoryCreate = Static<typeof OrganizationMemoryCreateSchema>;
export type OrganizationMemoryUpdate = Static<typeof OrganizationMemoryUpdateSchema>;
export type OrganizationMemoryDelete = Static<typeof OrganizationMemoryDeleteSchema>;
export type OrganizationMemoryScope = Static<typeof OrganizationMemoryScopeSchema>;
export type OrganizationMemoryEntry = {
  id: string;
  team_scope: string;
  scope: OrganizationMemoryScope;
  kind: OrganizationMemoryCreate["kind"];
  title: string;
  content: string;
  version: number;
  organization_version: number;
  provenance: { kind: "owner_recorded"; actor_id: string; created_at: string };
  updated_by: string;
  updated_at: string;
  shared_membership_ids: string[];
};
export type OrganizationMemoryPage = {
  items: OrganizationMemoryEntry[];
  next_cursor: string | null;
};
export type SharedOrganizationMemoryPage = {
  items: Array<
    Pick<
      OrganizationMemoryEntry,
      "id" | "scope" | "kind" | "title" | "content" | "version" | "updated_at"
    > & { provenance: "owner_recorded" }
  >;
  next_cursor: string | null;
};
