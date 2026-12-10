import { Type, type Static } from "typebox";
import { StarsOrganizationInputSchema, type StarsOrganizationInput } from "./stars-organization.js";

export const ManagementTemplateSchema = Type.Union([
  Type.Literal("auto"),
  Type.Literal("development"),
  Type.Literal("operations"),
  Type.Literal("marketing"),
  Type.Literal("research")
]);
export type ManagementTemplate = Static<typeof ManagementTemplateSchema>;
export const ManagementProposalInputSchema = Type.Union([
  Type.Object(
    {
      source: Type.Literal("template"),
      brief: Type.String({ minLength: 1, maxLength: 2000 }),
      department_name: Type.String({ minLength: 1, maxLength: 120 }),
      parent_id: Type.Union([Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" }), Type.Null()]),
      template: ManagementTemplateSchema
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      source: Type.Literal("candidate"),
      configuration: StarsOrganizationInputSchema
    },
    { additionalProperties: false }
  )
]);
export type ManagementProposalInput = Static<typeof ManagementProposalInputSchema>;

export type ManagementChange = {
  kind: "organization" | "department" | "participant" | "assignment";
  operation: "add" | "update";
  id: string;
  name: string;
  fields: string[];
};
export type ManagementProposal = {
  proposal_id: string;
  team_scope: string;
  base_version: number;
  source: ManagementProposalInput["source"];
  template: Exclude<ManagementTemplate, "auto"> | null;
  configuration: StarsOrganizationInput;
  changes: ManagementChange[];
  execution_enabled: false;
  requires_owner_confirmation: true;
};
