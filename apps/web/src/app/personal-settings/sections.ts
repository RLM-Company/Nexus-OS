export const categories = [
  [
    "general",
    "Общее",
    "settings",
    "тема цвет фон сияние интерфейс голос навигация текст скорость",
    "Пространство"
  ],
  ["custom", "Кастомизация", "paintbrush", "виджеты оформление рабочий стол", "Пространство"],
  ["pet", "Питомец", "multi-agent", "облака персонаж аватар анимации цвет", "Пространство"],
  [
    "model-settings",
    "Модель и чат",
    "chats",
    "api язык ответ стиль усилия ускорение общение адаптация обращение тон подробность эмодзи",
    "Работа"
  ],
  ["memory", "Память", "archive", "источники профиль история контекст сжатие", "Работа"],
  ["skills", "Навыки", "skills", "skills инструкции чатов проекты", "Работа"],
  ["apps", "Интеграции", "apps", "сервисы mcp github gmail документы разрешения", "Работа"],
  ["relay-settings", "English Relay", "repeat", "перевод английский", "Работа"],
  ["access", "Автономность", "shield", "разрешения подтверждения", "Работа"],
  ["team", "Команда", "branch", "агенты stars роли", "Работа"],
  ["scheduled-dispatches", "Расписание", "plans", "планировка задачи отправка", "Работа"],
  ["automation-settings", "Автоматизация", "bolt", "процедуры повтор", "Работа"],
  ["profile-settings", "Профиль", "owner", "имя обращение", "Аккаунт"],
  ["plans", "Тарифы", "features", "подписка pro plus", "Аккаунт"],
  [
    "account-usage",
    "Лимиты",
    "research",
    "токены квота расходы использование сброс 5 часов неделя баланс",
    "Аккаунт"
  ],
  ["session", "Сеансы", "link", "вход сессия владелец", "Аккаунт"],
  ["account-data", "Данные", "archive", "конфиденциальность хранилище экспорт удаление", "Аккаунт"],
  ["drive-storage", "Google Drive", "files", "диск копии", "Аккаунт"],
  ["help", "Справка", "headphones", "помощь", "Аккаунт"]
] as const;
export function resolveTab(id?: string) {
  const aliases: Record<string, string> = {
    "appearance-plans": "plans",
    "adaptive-ui": "custom",
    "interface-settings": "general",
    model: "model-settings"
  };
  return categories.find((row) => row[0] === (aliases[id ?? ""] ?? id))?.[0] ?? "general";
}
export function matching(query: string) {
  return categories.filter(([, label, , tags]) =>
    (label + " " + tags).toLowerCase().includes(query.trim().toLowerCase())
  );
}
