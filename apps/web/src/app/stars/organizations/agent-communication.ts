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

export const agentLanguages = {
  auto: "По контексту",
  ru: "Русский",
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  zh: "中文",
  ar: "العربية",
  hi: "हिन्दी",
  ja: "日本語",
  ko: "한국어",
  pt: "Português",
  it: "Italiano",
  tr: "Türkçe"
} satisfies Record<NonNullable<AgentCommunication["language"]>, string>;
