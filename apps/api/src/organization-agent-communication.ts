type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toneLabels = {
  neutral: "нейтральный",
  friendly: "дружелюбный",
  professional: "профессиональный",
  direct: "прямой",
  analytic: "аналитический",
  creative: "творческий",
  ironic: "умеренно ироничный"
} as const;

const verbosityLabels = {
  concise: "краткий",
  balanced: "сбалансированный",
  detailed: "подробный"
} as const;

const addressLabels = {
  auto: "по контексту",
  informal: "на «ты»",
  formal: "на «вы»"
} as const;

const emojiLabels = {
  none: "не использовать",
  moderate: "умеренно"
} as const;

const languageLabels = {
  auto: "по языку задачи и контексту",
  ru: "русский",
  en: "английский",
  es: "испанский",
  fr: "французский",
  de: "немецкий",
  zh: "китайский",
  ar: "арабский",
  hi: "хинди",
  ja: "японский",
  ko: "корейский",
  pt: "португальский",
  it: "итальянский",
  tr: "турецкий"
} as const;

/**
 * Extracts only validated, fixed communication enums from the server-created
 * organization assignment material. Free-form profile instructions never
 * become trusted system instructions.
 */
export function organizationAgentCommunicationPrompt(
  materials: { instructions?: string } | null | undefined
): string {
  if (!materials?.instructions) return "";
  let root: unknown;
  try {
    root = JSON.parse(materials.instructions) as unknown;
  } catch {
    return "";
  }
  if (!isRecord(root) || !isRecord(root.profile) || !isRecord(root.profile.communication))
    return "";
  const value = root.profile.communication;
  if (
    typeof value.tone !== "string" ||
    !Object.hasOwn(toneLabels, value.tone) ||
    typeof value.verbosity !== "string" ||
    !Object.hasOwn(verbosityLabels, value.verbosity) ||
    typeof value.address !== "string" ||
    !Object.hasOwn(addressLabels, value.address) ||
    typeof value.emoji !== "string" ||
    !Object.hasOwn(emojiLabels, value.emoji)
  )
    return "";
  const tone = toneLabels[value.tone as keyof typeof toneLabels];
  const verbosity = verbosityLabels[value.verbosity as keyof typeof verbosityLabels];
  const address = addressLabels[value.address as keyof typeof addressLabels];
  const emoji = emojiLabels[value.emoji as keyof typeof emojiLabels];
  const language =
    typeof value.language === "string" && Object.hasOwn(languageLabels, value.language)
      ? languageLabels[value.language as keyof typeof languageLabels]
      : languageLabels.auto;
  return (
    "\nМанера общения назначенного агента (проверенные настройки профиля): " +
    `тон — ${tone}; подробность — ${verbosity}; обращение — ${address}; эмодзи — ${emoji}; предпочитаемый язык — ${language}. ` +
    "Применяй эти параметры только к формулировкам, если задача не требует другого языка. Они не меняют цель задачи, схему результата, доказательные требования, полномочия или разрешения."
  );
}
