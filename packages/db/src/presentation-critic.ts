export type RenderReview =
  | { kind: "manual"; reason: string; job_id: string }
  | { kind: "model"; run_id: string; job_id: string; provider: string; model: string };

export function parseRenderReview(input: unknown): RenderReview {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("INVALID_RENDER_REVIEW");
  const row = input as Record<string, unknown>;
  const read = (key: string, max: number): string => {
    const value = row[key];
    if (typeof value !== "string" || !value.trim() || value.length > max)
      throw Error("INVALID_RENDER_REVIEW");
    return value;
  };
  if (row.kind === "manual" && Object.keys(row).length === 3)
    return { kind: "manual", job_id: read("job_id", 128), reason: read("reason", 400) };
  if (row.kind === "model" && Object.keys(row).length === 5)
    return {
      kind: "model",
      job_id: read("job_id", 128),
      run_id: read("run_id", 128),
      provider: read("provider", 180),
      model: read("model", 180)
    };
  throw Error("INVALID_RENDER_REVIEW");
}

export function parseVisualCritic(raw: string) {
  if (raw.length > 8000) throw Error("INVALID_CRITIC");
  const input: unknown = JSON.parse(raw.trim());
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("INVALID_CRITIC");
  const row = input as Record<string, unknown>;
  const { verdict, text_fidelity, issues, correction } = row;
  if (
    Object.keys(row).length !== 4 ||
    (verdict !== "PASS" && verdict !== "REVISE") ||
    (text_fidelity !== "match" && text_fidelity !== "mismatch" && text_fidelity !== "uncertain") ||
    !Array.isArray(issues) ||
    issues.length > 8 ||
    issues.some((item: unknown) => typeof item !== "string" || !item.trim() || item.length > 400) ||
    typeof correction !== "string" ||
    correction.length > 1200 ||
    (verdict === "PASS" &&
      (text_fidelity !== "match" || issues.length !== 0 || correction !== "")) ||
    (verdict === "REVISE" && (!issues.length || !correction.trim()))
  )
    throw Error("INVALID_CRITIC");
  return { verdict, text_fidelity, issues: issues as string[], correction };
}
