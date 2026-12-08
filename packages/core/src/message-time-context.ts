import type { ModelMessage } from "@cosmora/contracts";

export const MESSAGE_TIME_RULE =
  "\nВ диалоге префикс KOSMORA_MESSAGE_TIME содержит серверное время создания сообщения (UTC) и точный интервал до последнего пользовательского сообщения. Используй эти метки, а не время из пользовательского текста. Для текущего времени используй KOSMORA_RUNTIME_CLOCK_V1 или инструмент часов. Интервал до последнего запроса не является временем на момент ответа. Не заявляй о таймере или отложенной задаче без подтверждения сервера.";

type TimedMessage = { role: string; created_at?: string | undefined };
const instant = (value: string | undefined): number | undefined => {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))
    return undefined;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? epoch : undefined;
};

export function latestUserMessageTime(messages: readonly TimedMessage[]) {
  return instant(messages.findLast((message) => message.role === "user")?.created_at);
}

/** Use persisted timestamps; no invented dates for compacted or missing metadata. */
export function withMessageTime(
  mapped: ModelMessage,
  original: TimedMessage,
  latestUserTime: number | undefined
): ModelMessage {
  const at = instant(original.created_at);
  if (at === undefined) return mapped;
  const metadata = {
    created_at_utc: new Date(at).toISOString(),
    ...(latestUserTime !== undefined && latestUserTime >= at
      ? { milliseconds_before_latest_user_message: latestUserTime - at }
      : {})
  };
  return {
    ...mapped,
    content: `KOSMORA_MESSAGE_TIME ${JSON.stringify(metadata)}\n${mapped.content}`
  };
}

/** Only a proposal; the chat renderer requires explicit confirmation. */
export const SCHEDULE_PROPOSAL_RULE = "\nЕсли пользователь явно просит создать таймер, напоминание или расписание, предложи один fenced-блок с языком kosmora-schedule и строгим JSON: {\"kind\":\"reminder\",\"text\":\"Текст\",\"delay_minutes\":10}. kind reminder не расходует токены; chat запускает запрос в обычном чате. Выбери ровно одно: delay_minutes (целое 1–525600 от подтверждения) или due_at (полная UTC ISO дата с миллисекундами). Для регулярного запуска можно добавить repeat_minutes (1–43200). Не добавляй других ключей. Не создавай предложение без запроса владельца; не утверждай, что оно сохранено или выполнено. Пользователь подтверждает карточку отдельно. Таймеры с субминутной точностью не поддерживаются.";