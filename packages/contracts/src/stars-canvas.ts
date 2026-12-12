import { Type, type Static } from "typebox";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Coordinate = Type.Number({ minimum: -10000, maximum: 10000 });
export const OrganizationCanvasSchema = Type.Object(
  {
    nodes: Type.Array(
      Type.Object(
        {
          participant_id: Id,
          x: Coordinate,
          y: Coordinate,
          color: Type.Union([
            Type.Literal("blue"),
            Type.Literal("ice"),
            Type.Literal("sand"),
            Type.Literal("slate")
          ]),
          satellite_of: Type.Union([Id, Type.Null()])
        },
        { additionalProperties: false }
      ),
      { maxItems: 256 }
    ),
    edges: Type.Array(
      Type.Object(
        {
          id: Id,
          from: Id,
          to: Id,
          kind: Type.Union([
            Type.Literal("collaboration"),
            Type.Literal("dependency"),
            Type.Literal("chat")
          ]),
          label: Type.String({ maxLength: 120 })
        },
        { additionalProperties: false }
      ),
      { maxItems: 1024 }
    ),
    viewport: Type.Object(
      {
        zoom: Type.Number({ minimum: 0.15, maximum: 3 }),
        x: Coordinate,
        y: Coordinate
      },
      { additionalProperties: false }
    )
  },
  { additionalProperties: false }
);
export type OrganizationCanvas = Static<typeof OrganizationCanvasSchema>;
export const OrganizationCanvasUpdateSchema = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
    expected_organization_version: Type.Integer({
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER - 1
    }),
    canvas: OrganizationCanvasSchema
  },
  { additionalProperties: false }
);
export type OrganizationCanvasUpdate = Static<typeof OrganizationCanvasUpdateSchema>;
export type OrganizationCanvasView = {
  team_scope: string;
  version: number;
  organization_version: number;
  canvas: OrganizationCanvas;
  changed_at: string | null;
};
