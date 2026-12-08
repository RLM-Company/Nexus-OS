import { Type, type Static } from "typebox";

const id = Type.String({ minLength: 1, maxLength: 128 });
export const ProjectRoleSchema = Type.Union([
  Type.Literal("owner"),
  Type.Literal("editor"),
  Type.Literal("viewer")
]);
export type ProjectRole = Static<typeof ProjectRoleSchema>;

export const ProjectMemberInviteSchema = Type.Object(
  {
    account_id: id,
    role: Type.Union([Type.Literal("editor"), Type.Literal("viewer")])
  },
  { additionalProperties: false }
);
export type ProjectMemberInvite = Static<typeof ProjectMemberInviteSchema>;

export const ProjectMemberViewSchema = Type.Object(
  {
    account_id: id,
    role: ProjectRoleSchema,
    status: Type.Union([Type.Literal("invited"), Type.Literal("active")]),
    invited_at: Type.String({ maxLength: 40 }),
    accepted_at: Type.Union([Type.String({ maxLength: 40 }), Type.Null()])
  },
  { additionalProperties: false }
);
export type ProjectMemberView = Static<typeof ProjectMemberViewSchema>;

export const ProjectMembersViewSchema = Type.Object(
  {
    project_id: id,
    members: Type.Array(ProjectMemberViewSchema, { maxItems: 100 })
  },
  { additionalProperties: false }
);
export type ProjectMembersView = Static<typeof ProjectMembersViewSchema>;

/** Owner-only role change on a live member. `expected_token` is the member's
 * current acceptance token (`accepted_at`): it invalidates any editor grant
 * issued under the previous role. Owner cannot be assigned through this route. */
export const ProjectMemberRoleChangeSchema = Type.Object(
  {
    expected_token: Type.String({ minLength: 1, maxLength: 40 }),
    role: Type.Union([Type.Literal("editor"), Type.Literal("viewer")]),
    reason: Type.String({ minLength: 1, maxLength: 500 })
  },
  { additionalProperties: false }
);
export type ProjectMemberRoleChange = Static<typeof ProjectMemberRoleChangeSchema>;

/** Stars conflict arbitration. `from` values are evidence of two incompatible
 * human instructions, never proof of identity: the resolver is taken from the
 * authenticated session and checked against the mission's responsible actor. */
export const StarsConflictDecisionSchema = Type.Object(
  {
    client_request_id: id,
    conflict_index: Type.Integer({ minimum: 0 }),
    chosen_from: id,
    decision: Type.String({ minLength: 1, maxLength: 2000 })
  },
  { additionalProperties: false }
);
export type StarsConflictDecision = Static<typeof StarsConflictDecisionSchema>;

export const StarsConflictDecisionViewSchema = Type.Object(
  {
    id,
    mission_id: id,
    conflict_index: Type.Integer({ minimum: 0 }),
    chosen_from: id,
    decision: Type.String({ minLength: 1, maxLength: 2000 }),
    resolved_by: id,
    created_at: Type.String({ maxLength: 40 })
  },
  { additionalProperties: false }
);
export type StarsConflictDecisionView = Static<typeof StarsConflictDecisionViewSchema>;
