export const READ_TEMPLATES = [
  {
    id: "linear",
    name: "Linear",
    category: "Задачи",
    text: "Последние задачи рабочего пространства. До 20 записей.",
    access: "OAuth-токен Linear с правом read",
    server: true
  },
  {
    id: "github-projects",
    name: "GitHub Projects",
    category: "Разработка",
    text: "Проекты одной организации по её имени в GitHub.",
    access: "Токен GitHub с правом чтения проектов организации",
    server: true
  },
  {
    id: "dropbox",
    name: "Dropbox",
    category: "Материалы",
    text: "Файлы и папки в корне доступного пространства без загрузки содержимого.",
    access: "Токен Dropbox с правом files.metadata.read",
    server: true
  },
  {
    id: "google-tasks",
    name: "Google Tasks",
    category: "Задачи",
    text: "Списки задач выбранного аккаунта Google.",
    access: "Google · только чтение задач",
    server: false
  },
  {
    id: "microsoft-teams",
    name: "Microsoft Teams",
    category: "Общение",
    text: "Команды, в которых вы состоите напрямую. Нужен рабочий или учебный аккаунт.",
    access: "Microsoft · Team.ReadBasic.All",
    server: false
  },
  {
    id: "telegram-bot",
    name: "Telegram Bot API",
    category: "Общение",
    text: "Проверка имени и ID вашего бота без чтения и отправки сообщений.",
    access: "Токен отдельного бота. В Kosmora доступна только проверка getMe",
    server: true
  }
];
export const readTemplate = (id: string) => READ_TEMPLATES.find((item) => item.id === id);
export function lastRead(date?: string | null) {
  return date && Number.isFinite(Date.parse(date))
    ? "Последняя успешная проверка · " + new Date(date).toLocaleString("ru-RU")
    : "Успешных проверок пока нет";
}
/** Catalog presence is not a Kosmora connection. See the dated source matrix. */
export const ADDITIONAL_INTEGRATIONS = [
  ...READ_TEMPLATES.map(({ id, name, category, text }) => ({
    id,
    name,
    category,
    text,
    icon: category === "Общение" ? "chats" : category === "Материалы" ? "files" : "work",
    implemented: true,
    href: "#service-connections",
    action: "Доступ"
  })),
  {
    id: "gmail",
    name: "Gmail",
    icon: "chats",
    category: "Почта",
    text: "Поиск писем и чтение выбранного письма. Нужен отдельный доступ Gmail.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    icon: "work",
    category: "Календарь",
    text: "События основного календаря, поиск и период. Отдельный доступ к календарю.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  {
    id: "outlook-mail",
    name: "Outlook Mail",
    icon: "chats",
    category: "Почта",
    text: "Поиск и чтение писем через Microsoft Graph с делегированным доступом.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  {
    id: "outlook-calendar",
    name: "Outlook Calendar",
    icon: "work",
    category: "Календарь",
    text: "Первая страница событий основного календаря Microsoft.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  {
    id: "slack",
    name: "Slack",
    icon: "chats",
    category: "Общение",
    text: "Поиск сообщений в пределах доступа подключённого пользователя.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  {
    id: "notion",
    name: "Notion",
    icon: "files",
    category: "Знания",
    text: "Поиск страниц и источников данных по заголовкам среди доступных интеграции.",
    implemented: true,
    href: "#service-connections",
    action: "Операции проекта"
  },
  ...[
    ["SharePoint", "Материалы"],
    ["OneNote", "Знания"],
    ["Box", "Материалы"],
    ["Atlassian Rovo", "Задачи"],
    ["Trello", "Задачи"],
    ["monday.com", "Задачи"],
    ["Canva", "Дизайн"],
    ["Figma", "Дизайн"],
    ["Spotify", "Медиа"],
    ["Apple Music", "Медиа"],
    ["Runway", "Медиа"],
    ["HeyGen", "Медиа"],
    ["HubSpot", "Бизнес"],
    ["Salesforce", "Бизнес"],
    ["Attio", "Бизнес"],
    ["QuickBooks", "Бизнес"],
    ["Stripe", "Бизнес"],
    ["Supabase", "Разработка"],
    ["Vercel", "Разработка"],
    ["Datadog", "Разработка"],
    ["BigQuery", "Данные"],
    ["Tableau", "Данные"],
    ["Power BI", "Данные"],
    ["Readwise", "Знания"],
    ["Consensus", "Исследования"],
    ["Elicit", "Исследования"],
    ["SciSpace", "Исследования"],
    ["Scite", "Исследования"],
    ["Fireflies", "Созвоны"],
    ["Otter", "Созвоны"],
    ["Fathom", "Созвоны"],
    ["Granola", "Созвоны"],
    ["Booking.com", "Путешествия"],
    ["Expedia", "Путешествия"],
    ["Trip.com", "Путешествия"],
    ["Skyscanner", "Путешествия"]
  ].map(([name, category]) => ({
    id: `planned-${name!.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`,
    name: name!,
    icon: "apps",
    category: category!,
    text: "Отдельный адаптер Kosmora пока не реализован. Нужны проверка API/MCP сервиса, регистрация приложения и разрешения аккаунта.",
    implemented: false,
    href: "",
    action: ""
  }))
];
