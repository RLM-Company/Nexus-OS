export type CommunicationPreferences = {
  version: number;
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

export type CommunicationPatch = Partial<Omit<CommunicationPreferences, "version">>;

export function communicationWritePayload(
  current: CommunicationPreferences,
  patch: CommunicationPatch
): Omit<CommunicationPreferences, "version"> & { expected_version: number } {
  return {
    expected_version: current.version,
    adaptive: patch.adaptive ?? current.adaptive,
    address: patch.address ?? current.address,
    tone: patch.tone ?? current.tone,
    emoji: patch.emoji ?? current.emoji,
    structure: patch.structure ?? current.structure
  };
}

export function rebaseCommunicationPatch(
  latest: CommunicationPreferences,
  patch: CommunicationPatch
): CommunicationPreferences {
  return { ...latest, ...patch };
}

export function isCommunicationPreferences(value: unknown): value is CommunicationPreferences {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CommunicationPreferences>;
  return (
    Number.isSafeInteger(item.version) &&
    (item.version ?? -1) >= 0 &&
    typeof item.adaptive === "boolean" &&
    ["auto", "informal", "formal"].includes(item.address ?? "") &&
    [
      "auto",
      "neutral",
      "friendly",
      "professional",
      "direct",
      "analytic",
      "creative",
      "ironic"
    ].includes(item.tone ?? "") &&
    ["auto", "none", "moderate"].includes(item.emoji ?? "") &&
    ["auto", "prose", "structured"].includes(item.structure ?? "")
  );
}
