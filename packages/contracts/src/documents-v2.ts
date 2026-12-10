import { Type, type Static } from "typebox";

const id = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" });
const revision = Type.Integer({ minimum: 1 });
const page = Type.Integer({ minimum: 1, maximum: 100_000 });
const offset = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const hash = Type.String({ pattern: "^[a-f0-9]{64}$" });
const text = Type.String({ maxLength: 100_000 });
const mm = Type.Number({ minimum: 0, maximum: 500 });
const style = Type.Object(
  {
    font_family: Type.String({ minLength: 1, maxLength: 128 }),
    font_pt: Type.Number({ minimum: 4, maximum: 144 }),
    line_spacing: Type.Number({ minimum: 0.5, maximum: 4 }),
    first_line_mm: mm,
    alignment: Type.Union([
      Type.Literal("left"),
      Type.Literal("center"),
      Type.Literal("right"),
      Type.Literal("justify")
    ])
  },
  { additionalProperties: false }
);

export const DocumentsV2AnchorSchema = Type.Object(
  {
    source_id: id,
    source_revision: revision,
    page: Type.Union([page, Type.Null()]),
    fragment_id: id,
    fragment_sha256: hash,
    start_utf16: offset,
    end_utf16: offset,
    quote: Type.String({ minLength: 1, maxLength: 100_000 })
  },
  { additionalProperties: false }
);
export type DocumentsV2Anchor = Static<typeof DocumentsV2AnchorSchema>;

const base = { id, style_id: Type.Optional(id) };
export const DocumentInlineStyleSchema = Type.Object(
  {
    bold: Type.Optional(Type.Boolean()),
    italic: Type.Optional(Type.Boolean()),
    underline: Type.Optional(Type.Boolean()),
    color: Type.Optional(Type.String({ pattern: "^#[0-9a-fA-F]{6}$" })),
    font_family: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    font_pt: Type.Optional(Type.Number({ minimum: 4, maximum: 144 }))
  },
  { additionalProperties: false }
);
export type DocumentInlineStyle = Static<typeof DocumentInlineStyleSchema>;
export const DocumentTextSpanSchema = Type.Object(
  {
    start_utf16: offset,
    end_utf16: offset,
    style: DocumentInlineStyleSchema
  },
  { additionalProperties: false }
);
export type DocumentTextSpan = Static<typeof DocumentTextSpanSchema>;
const spans = Type.Optional(Type.Array(DocumentTextSpanSchema, { maxItems: 1000 }));
const list_kind = Type.Optional(Type.Union([Type.Literal("bullet"), Type.Literal("number")]));
const cell = Type.Array(text, { minItems: 1, maxItems: 100 });
const headingLevel = Type.Integer({ minimum: 1, maximum: 6 });
const tableRows = Type.Array(cell, { minItems: 1, maxItems: 1000 });
export const DocumentsV2BlockSchema = Type.Union([
  Type.Object(
    { ...base, kind: Type.Literal("paragraph"), text, spans, list_kind },
    { additionalProperties: false }
  ),
  Type.Object(
    { ...base, kind: Type.Literal("heading"), level: headingLevel, text, spans },
    { additionalProperties: false }
  ),
  Type.Object(
    { ...base, kind: Type.Literal("table"), rows: tableRows },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      ...base,
      kind: Type.Literal("image"),
      asset_id: id,
      alt: text,
      caption: Type.Optional(Type.String({ maxLength: 1000 })),
      width_percent: Type.Optional(Type.Number({ minimum: 10, maximum: 100 })),
      placement: Type.Optional(
        Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right")])
      ),
      wrap: Type.Optional(Type.Union([Type.Literal("block"), Type.Literal("around")]))
    },
    { additionalProperties: false }
  ),
  Type.Object({ ...base, kind: Type.Literal("page_break") }, { additionalProperties: false })
]);
export type DocumentsV2Block = Static<typeof DocumentsV2BlockSchema>;

const citationFields = { id, block_id: id, anchor: DocumentsV2AnchorSchema };
const citationSchema = Type.Object(citationFields, { additionalProperties: false });

export const DocumentsV2Schema = Type.Object(
  {
    format: Type.Literal("kosmora.document.v2"),
    id,
    revision,
    title: Type.String({ minLength: 1, maxLength: 500 }),
    template_ref: Type.Optional(Type.Object({ id, revision }, { additionalProperties: false })),
    page_layout: Type.Object(
      {
        width_mm: Type.Number({ minimum: 50, maximum: 500 }),
        height_mm: Type.Number({ minimum: 50, maximum: 500 }),
        margin_top_mm: mm,
        margin_bottom_mm: mm,
        margin_left_mm: mm,
        margin_right_mm: mm
      },
      { additionalProperties: false }
    ),
    default_style: style,
    page_chrome: Type.Optional(
      Type.Object(
        {
          header: Type.String({ maxLength: 120 }),
          footer: Type.String({ maxLength: 120 }),
          page_numbers: Type.Boolean()
        },
        { additionalProperties: false }
      )
    ),
    formatting_locked: Type.Boolean(),
    styles: Type.Array(Type.Object({ id, value: style }, { additionalProperties: false }), {
      maxItems: 1000
    }),
    blocks: Type.Array(DocumentsV2BlockSchema, { maxItems: 100_000 }),
    citations: Type.Array(citationSchema, { maxItems: 100_000 })
  },
  { additionalProperties: false }
);
export type DocumentsV2 = Static<typeof DocumentsV2Schema>;

export const DocumentsV2CoverageSchema = Type.Object(
  {
    source_id: id,
    source_revision: revision,
    total_pages: page,
    pages: Type.Array(
      Type.Object(
        {
          page,
          state: Type.Union([
            Type.Literal("pending"),
            Type.Literal("indexed"),
            Type.Literal("reviewed"),
            Type.Literal("unreadable"),
            Type.Literal("failed")
          ])
        },
        { additionalProperties: false }
      ),
      { maxItems: 100_000 }
    )
  },
  { additionalProperties: false }
);
export type DocumentsV2Coverage = Static<typeof DocumentsV2CoverageSchema>;

export const DocumentTemplateInputSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 160 }),
    description: Type.String({ maxLength: 1000 }),
    category: Type.Union([
      Type.Literal("general"),
      Type.Literal("academic"),
      Type.Literal("business")
    ]),
    page_layout: DocumentsV2Schema.properties.page_layout,
    default_style: style,
    sections: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9._-]+$" }),
          heading: Type.String({ minLength: 1, maxLength: 200 })
        },
        { additionalProperties: false }
      ),
      { maxItems: 40 }
    ),
    references: Type.Array(
      Type.Object({ source_id: id, sha256: hash }, { additionalProperties: false }),
      { maxItems: 5 }
    )
  },
  { additionalProperties: false }
);
export type DocumentTemplateInput = Static<typeof DocumentTemplateInputSchema>;
export type StoredDocumentTemplate = DocumentTemplateInput & { id: string; revision: number };

export const DocumentLayoutSampleSchema = Type.Object(
  {
    method: Type.Union([Type.Literal("docx_declared"), Type.Literal("pdf_first_page")]),
    page_layout: Type.Partial(DocumentsV2Schema.properties.page_layout, {
      additionalProperties: false
    }),
    default_style: Type.Partial(style, { additionalProperties: false })
  },
  { additionalProperties: false }
);
export type DocumentLayoutSample = Static<typeof DocumentLayoutSampleSchema>;
