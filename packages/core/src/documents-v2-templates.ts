import type { DocumentsV2, DocumentsV2Block, StoredDocumentTemplate } from "@cosmora/contracts";
import { validateDocumentsV2 } from "./documents-v2.js";

type Style = DocumentsV2["default_style"];
type Layout = DocumentsV2["page_layout"];
type Draft = Omit<DocumentsV2, "id" | "revision">;
type Section = { id: string; heading: string };
export type DocumentTemplate = {
  id: string;
  revision: number;
  name: string;
  category: "general" | "academic" | "business";
  description: string;
  page_layout: Layout;
  default_style: Style;
  sections: Section[];
};

const academic: Style = {
  font_family: "Times New Roman",
  font_pt: 14,
  line_spacing: 1.5,
  first_line_mm: 12.5,
  alignment: "justify"
};
const business: Style = {
  font_family: "Arial",
  font_pt: 11,
  line_spacing: 1.15,
  first_line_mm: 0,
  alignment: "left"
};
const a4: Layout = {
  width_mm: 210,
  height_mm: 297,
  margin_top_mm: 20,
  margin_bottom_mm: 20,
  margin_left_mm: 20,
  margin_right_mm: 20
};
function sections(entries: [string, string][]): Section[] {
  return entries.map(([id, heading]) => ({ id, heading }));
}
function preset(
  id: string,
  name: string,
  category: DocumentTemplate["category"],
  description: string,
  entries: [string, string][]
): DocumentTemplate {
  return {
    id,
    revision: 1,
    name,
    category,
    description,
    page_layout:
      category === "academic" ? { ...a4, margin_left_mm: 30, margin_right_mm: 15 } : { ...a4 },
    default_style: { ...(category === "academic" ? academic : business) },
    sections: sections(entries)
  };
}

const registry: DocumentTemplate[] = [
  preset("blank", "Пустой документ", "general", "Свободная структура.", []),
  preset("academic-essay", "Эссе", "academic", "Тезис, аргументы и вывод.", [
    ["intro", "Введение"],
    ["argument", "Основная часть"],
    ["conclusion", "Заключение"]
  ]),
  preset(
    "academic-research",
    "Исследовательская работа",
    "academic",
    "Постановка вопроса, методика и результаты.",
    [
      ["intro", "Введение"],
      ["method", "Материалы и методы"],
      ["results", "Результаты"],
      ["discussion", "Обсуждение"],
      ["conclusion", "Заключение"],
      ["sources", "Список источников"]
    ]
  ),
  preset(
    "business-report",
    "Деловой отчёт",
    "business",
    "Краткое резюме, результаты и дальнейшие действия.",
    [
      ["summary", "Краткое резюме"],
      ["results", "Результаты"],
      ["risks", "Риски и ограничения"],
      ["actions", "Следующие шаги"]
    ]
  ),
  preset(
    "business-memo",
    "Служебная записка",
    "business",
    "Контекст, вопрос и предлагаемое решение.",
    [
      ["context", "Контекст"],
      ["issue", "Вопрос"],
      ["proposal", "Предлагаемое решение"]
    ]
  ),
  preset(
    "business-letter",
    "Деловое письмо",
    "business",
    "Адресат, обращение, содержание и подпись.",
    [
      ["recipient", "Адресат"],
      ["body", "Содержание"],
      ["signature", "Подпись"]
    ]
  ),
  preset(
    "meeting-minutes",
    "Протокол встречи",
    "business",
    "Повестка, обсуждение, решения и поручения.",
    [
      ["agenda", "Повестка"],
      ["discussion", "Обсуждение"],
      ["decisions", "Решения"],
      ["actions", "Поручения"]
    ]
  )
];

/** Return independent copies so one user's customization cannot change the catalog. */
export function listDocumentTemplates(): DocumentTemplate[] {
  return structuredClone(registry);
}

/** Creates an editable draft with no invented facts or citations. Storage assigns identity. */
export function instantiateDocumentTemplate(input: {
  template_id: string;
  template_revision: number;
  title: string;
  formatting_locked?: boolean;
}): Draft {
  const template = registry.find(
    (item) => item.id === input.template_id && item.revision === input.template_revision
  );
  if (!template) throw Error("DOCUMENT_TEMPLATE_NOT_FOUND");
  return instantiateCustomDocumentTemplate(
    { ...template, references: [] },
    input.title,
    input.formatting_locked
  );
}

export function instantiateCustomDocumentTemplate(
  template: StoredDocumentTemplate,
  title: string,
  formattingLocked?: boolean
): Draft {
  if (!title.trim() || title.length > 500 || !title.isWellFormed())
    throw Error("INVALID_DOCUMENT_TITLE");
  const blocks: DocumentsV2Block[] = template.sections.flatMap((section): DocumentsV2Block[] => [
    { id: section.id + ":heading", kind: "heading", level: 1, text: section.heading },
    { id: section.id + ":body", kind: "paragraph", text: "" }
  ]);
  if (blocks.length === 0) blocks.push({ id: "body", kind: "paragraph", text: "" });
  const draft: Draft = {
    format: "kosmora.document.v2",
    title,
    template_ref: { id: template.id, revision: template.revision },
    page_layout: { ...template.page_layout },
    default_style: { ...template.default_style },
    formatting_locked: formattingLocked === true,
    styles: [],
    blocks,
    citations: []
  };
  if (validateDocumentsV2({ ...draft, id: "template-validation", revision: 1 }).length)
    throw Error("INVALID_DOCUMENT_TEMPLATE");
  return draft;
}
