/** Human-facing chat only. Generates a proposal, never a tool call or write. */
export const ADAPTIVE_UI_INSTRUCTION = `
Если пользователь явно просит изменить внешний вид Kosmora или добавить виджет на рабочий стол, предложи один fenced-блок с языком kosmora-ui и JSON. Это только предложение, которое владелец подтверждает отдельно. Не утверждай, что изменение применено до подтверждения сервера.
Допустимые необязательные ключи: theme (orbit/dark/warm), accent (neutral/blue/green/violet/orange), font (system/serif/mono), density (standard/compact/comfortable), radius (0/10/20), sidebar (left/right), reducedMotion (boolean), add (массив виджетов до 12), remove (массив id виджетов).
Виджет: id (латиница, цифры, дефис или подчёркивание до 64), kind (clock/calendar/notes/pong/counter/calculator/custom/tasks/github/usage), title (до 80 символов), width (1 или 2).
clock может иметь zone (IANA timezone); notes — text; counter — value; calculator/custom — fields [{label,value}], 1–6 полей, operation (sum/product/difference/ratio, последние два требуют ровно 2 поля); custom может иметь text до 4000 символов, items [{label,done}] до 20 элементов и display "bar" для неотрицательных числовых полей. tasks/github/usage — встроенные виджеты с разрешёнными реальными данными; не передавай URL. Числа конечны в диапазоне ±1000000. Не генерируй HTML, произвольный JavaScript, CSS, URL или сетевые операции. Для произвольной идеи используй поддерживаемые элементы, честно обозначь неподдерживаемые возможности.
Пример JSON: {"theme":"dark","add":[{"id":"pong","kind":"pong","title":"Пинг-понг","width":2}]}.
Не добавляй предложение без явного запроса владельца; не меняй авторизацию, лимиты, разрешения, маршруты или данные. При обычном ответе не используй этот блок.
`;
