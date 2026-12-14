import type { ToolSurface } from "./workspace-sections";
import type { IconName } from "./workspace-icons";
export type Tool = {
  id: string;
  title: string;
  description: string;
  category: string;
  icon: IconName;
  color: string;
  target: ToolSurface | "tables";
  tab?: string;
  keywords: string;
  example: string;
};
export const tools: Tool[] = [
  {
    id: "research",
    target: "research",
    title: "Deep Research",
    category: "Исследования",
    icon: "research",
    color: "#7450dc",
    description: "Соберите источники и сравните факты в отчёте со ссылками.",
    keywords: "исследование поиск изучить рынок глубинный обзор дип ресерч",
    example: "Сравни предложения трёх конкурентов. Укажи даты, ссылки и расхождения в источниках."
  },
  {
    id: "slides",
    target: "presentations",
    title: "Презентации",
    category: "Творчество",
    icon: "presentations",
    color: "#de6740",
    description: "Превратите текст и референсы в слайды для выступления.",
    keywords: "pptx powerpoint слайды презентация доклад питч защита",
    example:
      "Предложи структуру презентации на 8 слайдов по моему материалу и заметки для выступления."
  },
  {
    id: "images",
    target: "images",
    title: "Изображения",
    category: "Творчество",
    icon: "images",
    color: "#bd4b93",
    description: "Создайте иллюстрацию по описанию или образцу.",
    keywords: "нарисовать рисунок фото картинка генерация обложка логотип",
    example: "Разработай три варианта композиции для обложки альбома в стиле моего референса."
  },
  {
    id: "files",
    target: "files",
    title: "Документы",
    category: "Документы",
    icon: "files",
    color: "#3477d7",
    description: "Разберите PDF, найдите цитаты или подготовьте документ.",
    keywords: "отчёт файл pdf docx word текст прочитать проанализировать финансовый анализ договор",
    example:
      "Проанализируй финансовый отчёт. Укажи страницы с исходными данными и выдели основные риски."
  },
  {
    id: "tables",
    target: "tables",
    title: "Таблицы и графики",
    category: "Документы",
    icon: "plans",
    color: "#179370",
    description: "Сравните данные, рассчитайте показатели и постройте диаграмму.",
    keywords: "график таблица визуализация excel xlsx csv диаграмма выручка сводная",
    example: "Сравни выручку по кварталам, рассчитай темпы роста и предложи график динамики."
  },
  {
    id: "sites",
    target: "sites",
    title: "Сайты",
    category: "Разработка",
    icon: "sites",
    color: "#397fa0",
    description: "Соберите сайт по макету и проверьте его в предпросмотре.",
    keywords: "лендинг сайт веб страница дизайн frontend интерфейс",
    example:
      "Составь план адаптивного лендинга для продукта с галереей работ и заявкой на консультацию."
  },
  {
    id: "code",
    target: "code",
    title: "Koscode",
    category: "Разработка",
    icon: "code",
    color: "#5966b9",
    description: "Разберите код, исправьте ошибки и проверьте изменения.",
    keywords: "программирование гитхаб github репозиторий баг тест код коскод",
    example: "Проверь изменения в проекте, опиши возможные регрессии и предложи тесты."
  },
  {
    id: "games",
    target: "games",
    title: "Игры",
    category: "Разработка",
    icon: "games",
    color: "#9053cc",
    description: "Спроектируйте механику, сцену и управление для игры.",
    keywords: "игра игры games геймс 3d разработка прототип",
    example: "Составь технический план трёхмерной игры с исследованием мира и физикой транспорта."
  },
  {
    id: "work",
    target: "work",
    title: "Koswork",
    category: "Продуктивность",
    icon: "work",
    color: "#b87a28",
    description: "Разбейте сложную задачу на этапы и следите за результатами.",
    keywords: "проект работа задачи ворк планирование",
    example: "Разбей запуск продукта на этапы, укажи зависимости и критерии готовности."
  },
  {
    id: "stars",
    target: "multi-agent",
    title: "Stars",
    category: "Агенты",
    icon: "multi-agent",
    color: "#7850dc",
    description: "Создайте агентов, распределите роли и свяжите их на карте.",
    keywords: "команда агент мультиагент старс организация",
    example: "Предложи роли для команды из двух агентов и порядок передачи задачи между ними."
  },
  {
    id: "schedule",
    target: "settings",
    tab: "scheduled-dispatches",
    title: "Расписание",
    category: "Продуктивность",
    icon: "bell",
    color: "#c27434",
    description: "Настройте отправку задач по времени и регулярные напоминания.",
    keywords: "напомнить таймер расписание запланировать каждый день будильник",
    example: "Составь текст еженедельного напоминания о проверке дедлайнов и выбери время."
  },
  {
    id: "auto",
    target: "settings",
    tab: "automation-settings",
    title: "Автоматизация",
    category: "Продуктивность",
    icon: "repeat",
    color: "#168877",
    description: "Настройте повторяющиеся действия для рабочих процессов.",
    keywords: "процедура повтор автоматические сценарий",
    example: "Опиши, как автоматизировать еженедельный сбор показателей и проверку отчёта."
  },
  {
    id: "apps",
    target: "apps",
    title: "Интеграции",
    category: "Интеграции",
    icon: "apps",
    color: "#4976cd",
    description: "Подключите сервисы и проверьте разрешения проекта.",
    keywords: "mcp google drive gmail почта slack notion github подключить сервис",
    example: "Какие разрешения нужны, чтобы искать документы в Google Drive без изменения файлов?"
  },
  {
    id: "skills",
    target: "settings",
    tab: "skills",
    title: "Навыки",
    category: "Навыки",
    icon: "skills",
    color: "#bd4b93",
    description: "Выберите инструкции для конкретного чата или проекта.",
    keywords: "skill skills скилы скиллы инструкции стиль",
    example: "Помоги составить инструкцию для редактора, который сохраняет мой авторский стиль."
  },
  {
    id: "memory",
    target: "settings",
    tab: "memory",
    title: "Память",
    category: "Агенты",
    icon: "archive",
    color: "#687498",
    description: "Проверьте, какие сведения доступны в чате или проекте.",
    keywords: "история контекст память заметки запомнить",
    example: "Помоги выделить из переписки важные решения для памяти проекта."
  }
];
const normalize = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/ё/g, "е")
    .match(/[а-яa-z0-9]+/g) ?? [];
export function searchTools(list: Tool[], query: string) {
  const terms = normalize(query).filter(
    (t) =>
      t.length > 1 &&
      ![
        "мне",
        "хочу",
        "помоги",
        "сделать",
        "нужно",
        "для",
        "построить",
        "создать",
        "по",
        "на",
        "из",
        "как",
        "со"
      ].includes(t)
  );
  if (!terms.length) return list;
  return list
    .map((tool) => {
      const title = normalize(tool.title),
        words = normalize(
          [
            tool.keywords,
            tool.category,
            terms.length < 3 || tool.id.startsWith("mine:") ? tool.description : ""
          ].join(" ")
        );
      const score = terms.reduce((s, t) => {
        const part = t.length > 5 ? t.slice(0, Math.max(4, t.length - 3)) : t;
        return (
          s +
          (title.includes(t)
            ? 10
            : title.some((w) => w.startsWith(part))
              ? 6
              : words.some((w) => w.startsWith(part))
                ? 2
                : 0)
        );
      }, 0);
      return { tool, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.tool);
}
export type Shelf = { pins: string[]; recent: string[]; groups: { name: string; ids: string[] }[] };
export function readShelf(key: string | null): Shelf {
  const empty = { pins: [], recent: [], groups: [] };
  if (!key) return empty;
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null") as Shelf | null;
    const ids = (v: string[]) => Array.isArray(v) && v.every((x) => typeof x === "string");
    if (
      data &&
      ids(data.pins) &&
      ids(data.recent) &&
      Array.isArray(data.groups) &&
      data.groups.every((g) => typeof g.name === "string" && ids(g.ids))
    )
      return data;
  } catch {
    return empty;
  }
  return empty;
}
