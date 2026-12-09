import type { ReferenceAnalysis } from "./presentation-reference-analysis.js";

export type PresentationDesign = {
  palette: string[];
  typography: string;
  composition: string;
  imagery: string;
  textures: string;
  style: string;
  density: "airy" | "balanced" | "dense";
  instructions: string;
};

export function parsePresentationDesign(input: unknown): PresentationDesign {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("INVALID_PRESENTATION_DESIGN");
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== 8 ||
    !Array.isArray(value.palette) ||
    value.palette.length < 1 ||
    value.palette.length > 8 ||
    value.palette.some(
      (color: unknown) => typeof color !== "string" || !/^#[a-f0-9]{6}$/iu.test(color)
    )
  )
    throw Error("INVALID_PRESENTATION_DESIGN");
  const read = (key: string, limit: number, optional = false): string => {
    const field = value[key];
    if (
      typeof field !== "string" ||
      (!optional && !field.trim()) ||
      field.length > limit ||
      Array.from(field).some((c) => {
        const n = c.charCodeAt(0);
        return (n < 32 && ![9, 10, 13].includes(n)) || n === 127;
      })
    )
      throw Error("INVALID_PRESENTATION_DESIGN");
    return field;
  };
  const density = value.density;
  if (density !== "airy" && density !== "balanced" && density !== "dense")
    throw Error("INVALID_PRESENTATION_DESIGN");
  const palette = value.palette.map((color: string) => color.toUpperCase());
  if (new Set(palette).size !== palette.length) throw Error("INVALID_PRESENTATION_DESIGN");
  return {
    palette,
    typography: read("typography", 1200),
    composition: read("composition", 1200),
    imagery: read("imagery", 1200),
    textures: read("textures", 1200),
    style: read("style", 1200),
    density,
    instructions: read("instructions", 3000, true)
  };
}

/** A local editable starting point, never a claim of model-generated design. */
export function proposePresentationDesign(analysis?: ReferenceAnalysis): PresentationDesign {
  if (analysis)
    return parsePresentationDesign({
      palette: [...new Set(analysis.palette.map((color) => color.toUpperCase()))],
      typography: analysis.typography,
      composition: analysis.composition,
      imagery: analysis.imagery,
      textures: analysis.textures,
      style: analysis.style,
      density: "balanced",
      instructions: ""
    });
  return {
    palette: ["#F5F5F0", "#202124", "#526778"],
    typography: "Readable sans-serif, distinct heading and body hierarchy",
    composition: "Consistent margins and grid; vary layout to fit the content",
    imagery: "Relevant visuals; avoid repeated decorative images",
    textures: "Clean matte backgrounds",
    style: "Contemporary editorial",
    density: "balanced",
    instructions: "Maintain readable contrast and a coherent visual identity."
  };
}
