import type { StarsOrganizationInput } from "@cosmora/contracts";

export type AgentCommunication = NonNullable<
  NonNullable<StarsOrganizationInput["participants"][number]["agent_profile"]>["communication"]
>;

export const defaultAgentCommunication: AgentCommunication = {
  tone: "neutral",
  verbosity: "balanced",
  address: "auto",
  emoji: "none"
};
