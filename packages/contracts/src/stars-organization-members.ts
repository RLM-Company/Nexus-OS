import { Type, type Static } from "typebox";

export const OrganizationMemberInviteSchema = Type.Object(
  {
    account_id: Type.String({ minLength: 1, maxLength: 128 }),
    assignment_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }),
    expected_version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 })
  },
  { additionalProperties: false }
);
export type OrganizationMemberInvite = Static<typeof OrganizationMemberInviteSchema>;
export type OrganizationMembership = {
  id: string;
  team_scope: string;
  account_id: string;
  invited_by: string;
  organization_name: string;
  assignment_title: string;
  assignment_id: string;
  organization_version: number;
  status: "invited" | "active" | "revoked";
  invited_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};
export type OrganizationMemberPage = {
  items: OrganizationMembership[];
  next_cursor: string | null;
};
export type OrganizationMemberWorkspace = {
  membership: OrganizationMembership;
  organization_name: string;
  department_name: string;
  assignment_title: string;
  messages: Array<{ sequence: number; text: string; created_at: string }>;
  next_cursor: number | null;
  execution_enabled: false;
};
