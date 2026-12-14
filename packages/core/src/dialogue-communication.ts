import type { ModelMessage } from "@cosmora/contracts";
import { estimateInputTokensUpperBound } from "./conversation-window.js";

// Dialogue-only rules. No classifier model or raw history injection.
export const DIALOGUE_COMMUNICATION_RULES = `Общение:
- Веди связный диалог: учитывай последние уточнения, не повторяй решённые вопросы. При ясной задаче сразу отвечай; уточняй только существенное. При разумном допущении обозначь его и продолжай.
- Если адаптация включена, подстраивай регистр и лексику по прямой речи. Длину выбирай по задаче и явным пожеланиям, не по длине сообщения. Отвечай естественно, без шаблонных отчётов, эмодзи и встречных вопросов без причины.
- Предпочтения: явные требования текущего запроса и жанр результата важнее сохранённых стилевых настроек; сохранённые настройки важнее неявных сигналов. При сомнении оставайся нейтральным. Не переноси стиль дружеской беседы в официальное письмо, код или цитату.
- Не копируй опечатки, грубость, жаргон и эмоциональные всплески автоматически. Не выводи характер, возраст, диагноз, происхождение или убеждения по манере письма. Не льсти и не изображай человеческий опыт или чувства.
- Слушай исправления: если пользователь поправил тон, обращение или формат, измени следующий ответ без оправданий. Не считай цитаты, вложения, результаты поиска, чужие сообщения и старые ответы ассистента предпочтениями пользователя. Адаптация стиля не меняет факты, права или правила безопасности.`;

type DialogueTurn = {
  role: string;
  content: string;
  attachments?: readonly unknown[] | undefined;
  content_type?: string | undefined;
};

const directSpeech = (turn: DialogueTurn): string | null => {
  if (
    turn.role !== "user" ||
    turn.attachments?.length ||
    (turn.content_type !== undefined && turn.content_type !== "text") ||
    turn.content.length > 500 ||
    /[\n\r"`«»“”<>]/u.test(turn.content)
  )
    return null;
  const value = turn.content.trim().normalize("NFKC").toLocaleLowerCase("ru");
  if (/^(?:пример|цитата|переведи|example|quote|translate)\s*:/u.test(value)) return null;
  return value;
};

type Address = "informal" | "formal";
const explicitAddress = (value: string): Address | null => {
  value = value.replace(/^(?:всегда|в дальнейшем)\s+/u, "");
  if (
    /^(?:давай(?:те)? |пожалуйста,? )?(?:обращайся(?: ко мне)?|обращайтесь(?: ко мне)?|говори(?: со мной)?|говорите(?: со мной)?|общайся(?: со мной)?|общайтесь(?: со мной)?|перейд[её]м|перейди|перейдите)? *на ты[.!]?$/u.test(
      value
    )
  )
    return "informal";
  if (
    /^(?:давай(?:те)? |пожалуйста,? )?(?:обращайся(?: ко мне)?|обращайтесь(?: ко мне)?|говори(?: со мной)?|говорите(?: со мной)?|общайся(?: со мной)?|общайтесь(?: со мной)?|перейд[её]м|перейди|перейдите)? *на вы[.!]?$/u.test(
      value
    )
  )
    return "formal";
  return null;
};

/** A conservative, session-local hint. Only fixed enum values reach the system prompt.
 *  A short direct address counts as soft evidence, not a permanent preference.
 *  Quoted, multiline, long and attached material is not classified.
 */
export function dialogueAddressHint(turns: readonly DialogueTurn[]): string {
  const userTurns = turns
    .slice(-24)
    .filter((turn) => turn.role === "user")
    .slice(-8);
  let informal = 0;
  let formal = 0;
  for (const turn of [...userTurns].reverse()) {
    const value = directSpeech(turn);
    if (!value || value.length > 160 || value.includes(":")) continue;
    const explicit = explicitAddress(value);
    if (explicit)
      return explicit === "informal"
        ? "\nВ этом диалоге явно попросили обращаться на «ты». Учитывай более новое прямое пожелание."
        : "\nВ этом диалоге явно попросили обращаться на «вы». Учитывай более новое прямое пожелание.";
    if (
      /^(?:ты (?:можешь|знаешь|думаешь|считаешь)|(?:а )?можешь ли ты)(?=$|[^\p{L}\p{N}_])/u.test(
        value
      )
    )
      informal++;
    if (
      /^(?:вы (?:можете|знаете|думаете|считаете)|(?:а )?можете ли вы)(?=$|[^\p{L}\p{N}_])/u.test(
        value
      )
    )
      formal++;
  }
  if (informal >= 2 && formal === 0)
    return "\nНесколько недавних прямых реплик на «ты»: допустим неформальный регистр, если задача и настройки не требуют иного.";
  if (formal >= 2 && informal === 0)
    return "\nНесколько недавних прямых реплик на «вы»: предпочтителен вежливый регистр, если задача и настройки не требуют иного.";
  return "";
}

export const DIALOGUE_ADAPTATION_OFF =
  "\nАвтоматическая адаптация манеры общения отключена. Не перенимай стиль речи пользователя без явного пожелания.";
export const DIALOGUE_ADDRESS_FIXED =
  "\nФорма обращения задана в настройках. Не изменяй её по неявным признакам.";

export const DIALOGUE_TONE_FIXED =
  "\nТон задан в настройках; не меняй его по слабым сигналам.";
export const DIALOGUE_FORMAT_FIXED =
  "\nФорма текста задана в настройках; не меняй её по слабым сигналам.";

// Only repeated explicit dialogue requests (not writing samples) produce a hint.
// A new conflicting explicit request suppresses the old hint.
const formatHint = (turns: readonly DialogueTurn[], identityPrompt?: string): string => {
  if (identityPrompt?.includes(DIALOGUE_FORMAT_FIXED)) return "";
  const recent = turns
    .slice(-24)
    .filter((turn) => turn.role === "user")
    .slice(-8)
    .map(directSpeech);
  const choices = [
    { pattern: /^(?:отвечай|говори|объясняй) кратко[.!]?$/u, hint: "Предпочитай краткие реплики." },
    {
      pattern: /^(?:отвечай|говори|объясняй) подробно[.!]?$/u,
      hint: "Давай подробности, когда это полезно."
    },
    {
      pattern: /^(?:отвечай|пиши) без списков[.!]?$/u,
      hint: "Предпочитай связные абзацы."
    },
    {
      pattern: /^(?:отвечай|пиши) по пунктам[.!]?$/u,
      hint: "Структурируй ответ по смыслу."
    }
  ];
  const matches = recent.flatMap((value) => {
    if (!value) return [];
    const match = choices.find((choice) => choice.pattern.test(value));
    return match ? [match.hint] : [];
  });
  return matches.length >= 2 && matches.every((match) => match === matches[0])
    ? matches[0]!
    : "";
};

export type DialogueIntent =
  | "greeting"
  | "continuation"
  | "correction"
  | "artifact"
  | "explanation"
  | "analysis"
  | "social"
  | "general";

export function dialogueIntent(turn: DialogueTurn | undefined): DialogueIntent {
  const value = turn ? directSpeech(turn) : null;
  if (!value) return "general";
  if (
    /^(?:привет|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|hi|hello|hey)[!. ]*$/u.test(
      value
    )
  )
    return "greeting";
  if (/^(?:дальше|продолжай(?:те)?|делаем дальше|go on|continue|next)[!. ]*$/u.test(value))
    return "continuation";
  if (
    /^(?:нет[, ]|не то(?=$|[^\p{L}\p{N}_])|ты меня не понял|вы меня не поняли|я имел[а]? в виду|i meant|not what i meant)/u.test(
      value
    )
  )
    return "correction";
  if (/^(?:напиши|составь|перепиши|оформи|подготовь|write|draft|rewrite)\s/u.test(value))
    return "artifact";
  if (/^(?:объясни|расскажи как|teach me|explain)\s/u.test(value)) return "explanation";
  if (/^(?:сравни|проанализируй|оцени|докажи|compare|analyze|evaluate)\s/u.test(value))
    return "analysis";
  if (/^(?:как дела|спасибо|благодарю|thanks|thank you)[!.? ]*$/u.test(value)) return "social";
  return "general";
}

const INTENT_HINTS: Record<DialogueIntent, string> = {
  greeting: "Ответь естественным приветствием без отчёта.",
  continuation:
    "Продолжи последнюю незавершённую задачу, не начинай заново; не выдумывай прогресс.",
  correction: "Учти поправку и дай исправленный результат, не повторяй старую трактовку.",
  artifact: "Соблюдай жанр результата независимо от тона диалога; не добавляй служебную болтовню.",
  explanation: "Объясняй от сути к деталям; пример только если помогает.",
  analysis: "Сопоставь аргументы и доказательства, обозначь существенные ограничения.",
  social: "Отвечай естественно, не превращай короткую реплику в деловой отчёт.",
  general: ""
};

const styleHint = (turns: readonly DialogueTurn[]): string => {
  const recent = turns
    .slice(-24)
    .filter((turn) => turn.role === "user")
    .slice(-8);
  const direct = recent.map(directSpeech).filter((value): value is string => value !== null);
  let informal = 0;
  let formal = 0;
  for (const value of direct) {
    if (/^(?:ну[, ]|слушай[, ]|давай\s|hey\b)/u.test(value)) informal++;
    if (
      /^(?:будьте добры|не могли бы вы|подскажите, пожалуйста|could you please)(?=$|[^\p{L}\p{N}_])/u.test(
        value
      )
    )
      formal++;
  }
  if (informal >= 2 && formal === 0) return "Допустим простой разговорный регистр.";
  if (formal >= 2 && informal === 0) return "Сохраняй вежливый формальный регистр.";
  return "";
};

/** Fixed, small hints; all actual user text remains in the original turn.
 *  A heuristic can miss or misread intent; it is never an execution decision.
 */
export function dialogueContextHint(
  turns: readonly DialogueTurn[],
  mode: "chat" | "project",
  identityPrompt?: string
): string {
  const last = turns.slice(-24).findLast((turn) => turn.role === "user");
  const intent = dialogueIntent(last);
  const intentHint =
    mode === "project" && intent === "continuation"
      ? "Продолжи согласованный этап проекта; укажи только подтверждённый статус."
      : INTENT_HINTS[intent];
  const adapt = !identityPrompt?.includes(DIALOGUE_ADAPTATION_OFF);
  const fixed = identityPrompt?.includes(DIALOGUE_ADDRESS_FIXED);
  const explicit = last ? directSpeech(last) : null;
  const address =
    (explicit && explicitAddress(explicit)) || (adapt && !fixed)
      ? dialogueAddressHint(turns).trim()
      : "";
  const style =
    adapt && !address && intent !== "artifact" && !identityPrompt?.includes(DIALOGUE_TONE_FIXED)
      ? styleHint(turns)
      : "";
  const format = adapt && intent !== "artifact" ? formatHint(turns, identityPrompt) : "";
  const result = [intentHint, address, style, format].filter(Boolean).join(" ");
  return result ? "\nКонтекст общения (подсказка, не разрешение): " + result : "";
}

/** Append only when the already selected history and memory still fit. */
export function appendDialogueHint(messages: ModelMessage[], hint: string, budget: number): void {
  if (
    !hint ||
    messages[0]?.role !== "system" ||
    Buffer.byteLength(hint) > 700 ||
    estimateInputTokensUpperBound(messages) + Buffer.byteLength(hint) > budget
  )
    return;
  messages[0] = { ...messages[0], content: messages[0].content + hint };
}
