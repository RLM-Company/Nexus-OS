export type ReferenceAnalysis = {
  palette: string[];
  typography: string;
  composition: string;
  imagery: string;
  textures: string;
  style: string;
  uncertainty: string;
};

export function parseReferenceAnalysis(raw: string): ReferenceAnalysis {
  if (raw.length > 12_000) throw Error("INVALID_REFERENCE_ANALYSIS");
  const value: unknown = JSON.parse(
    raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gu, "")
  );
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("INVALID_REFERENCE_ANALYSIS");
  const item = value as Record<string, unknown>;
  const fields = [
    "typography",
    "composition",
    "imagery",
    "textures",
    "style",
    "uncertainty"
  ] as const;
  if (
    Object.keys(item).length !== fields.length + 1 ||
    !Array.isArray(item.palette) ||
    item.palette.length < 1 ||
    item.palette.length > 8 ||
    item.palette.some(
      (color: unknown) => typeof color !== "string" || !/^#[a-f0-9]{6}$/iu.test(color)
    )
  )
    throw Error("INVALID_REFERENCE_ANALYSIS");
  const read = (key: (typeof fields)[number]): string => {
    const text = item[key];
    if (typeof text !== "string" || !text.trim() || text.length > 1200)
      throw Error("INVALID_REFERENCE_ANALYSIS");
    return text;
  };
  return {
    palette: item.palette.map((color: string) => color.toUpperCase()),
    typography: read("typography"),
    composition: read("composition"),
    imagery: read("imagery"),
    textures: read("textures"),
    style: read("style"),
    uncertainty: read("uncertainty")
  };
}

export type ApprovedReferenceAnalysis = {
  run_id: string;
  fingerprint: string;
  provider: string;
  model: string;
  analysis: ReferenceAnalysis;
};

export function parseApprovedReferenceAnalysis(input: unknown): ApprovedReferenceAnalysis {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("INVALID_REFERENCE_ANALYSIS");
  const value = input as Record<string, unknown>;
  const read = (key: string, max: number): string => {
    const field = value[key];
    if (typeof field !== "string" || !field.trim() || field.length > max)
      throw Error("INVALID_REFERENCE_ANALYSIS");
    return field;
  };
  if (Object.keys(value).length !== 5) throw Error("INVALID_REFERENCE_ANALYSIS");
  const fingerprint = read("fingerprint", 64);
  if (!/^[a-f0-9]{64}$/u.test(fingerprint)) throw Error("INVALID_REFERENCE_ANALYSIS");
  return {
    run_id: read("run_id", 128),
    fingerprint,
    provider: read("provider", 180),
    model: read("model", 180),
    analysis: parseReferenceAnalysis(JSON.stringify(value.analysis))
  };
}
