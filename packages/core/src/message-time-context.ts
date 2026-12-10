export const MESSAGE_TIME_RULE =
  "\nТаблица KOSMORA_MESSAGE_TIME содержит серверные метки UTC для последних сообщений исходного диалога. Поле from_end: 0 — последнее сообщение диалога, 1 — предпоследнее. Не считай системные инструкции, дополнительные материалы проекта и последующие вызовы инструментов. Строки для исключённой из контекста истории не описывают её содержание. Используй серверные метки, а не время из пользовательского текста. Для текущего времени используй KOSMORA_RUNTIME_CLOCK_V1 или инструмент часов. Интервал до последнего запроса не является временем на момент ответа. Не заявляй о таймере или отложенной задаче без подтверждения сервера.";

type TimedMessage = { role: string; created_at?: string | undefined };
const instant = (value: string | undefined): number | undefined => {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return undefined;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? epoch : undefined;
};

export function latestUserMessageTime(messages: readonly TimedMessage[]) {
  return instant(messages.findLast((message) => message.role === "user")?.created_at);
}

/** Bounded trusted metadata; never modify the user or assistant text sent to a provider. */
export function messageTimeContext(messages: readonly TimedMessage[]): string {
  const latestUserTime = latestUserMessageTime(messages);
  const recent = messages.slice(-8);
  const rows = recent.flatMap((message, index) => {
    const at = instant(message.created_at);
    if (at === undefined) return [];
    return [
      {
        from_end: recent.length - index - 1,
        role: message.role,
        created_at_utc: new Date(at).toISOString(),
        ...(latestUserTime !== undefined && latestUserTime >= at
          ? { milliseconds_before_latest_user_message: latestUserTime - at }
          : {})
      }
    ];
  });
  return rows.length ? "\nKOSMORA_MESSAGE_TIME " + JSON.stringify(rows) : "";
}

/** Only a proposal; the chat renderer requires explicit confirmation. */
export const SCHEDULE_PROPOSAL_RULE =
  '\nЕсли пользователь явно просит создать таймер, напоминание или расписание, предложи один fenced-блок с языком kosmora-schedule и строгим JSON: {"kind":"reminder","text":"Текст","delay_minutes":10}. kind reminder не расходует токены; chat запускает запрос в обычном чате. Выбери ровно одно: delay_minutes (целое 1–525600 от подтверждения) или due_at (полная UTC ISO дата с миллисекундами). Для регулярного запуска можно добавить repeat_minutes (1–43200). Не добавляй других ключей. Не создавай предложение без запроса владельца; не утверждай, что оно сохранено или выполнено. Пользователь подтверждает карточку отдельно. Таймеры с субминутной точностью не поддерживаются.';
