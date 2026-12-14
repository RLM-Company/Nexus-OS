import { Type } from "typebox";

export const CommunicationUpdateSchema = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
    adaptive: Type.Boolean(),
    address: Type.Union([Type.Literal("auto"), Type.Literal("informal"), Type.Literal("formal")]),
    tone: Type.Union([
      Type.Literal("auto"),
      Type.Literal("neutral"),
      Type.Literal("friendly"),
      Type.Literal("professional"),
      Type.Literal("direct"),
      Type.Literal("analytic"),
      Type.Literal("creative"),
      Type.Literal("ironic")
    ]),
    emoji: Type.Union([Type.Literal("auto"), Type.Literal("none"), Type.Literal("moderate")]),
    structure: Type.Union([Type.Literal("auto"), Type.Literal("prose"), Type.Literal("structured")])
  },
  { additionalProperties: false }
);
