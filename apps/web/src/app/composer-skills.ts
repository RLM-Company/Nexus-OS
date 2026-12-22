export const COMPOSER_SKILLS = [
  { id: "files", label: "Анализ файлов" },
  { id: "research", label: "Deep Research" },
  { id: "documents", label: "Документы" },
  { id: "tables", label: "Таблицы" },
  { id: "presentations", label: "Презентации" },
  { id: "canvas", label: "Canvas" },
  { id: "sites", label: "Сайты" },
  { id: "games", label: "Games" },
  { id: "forma", label: "3D-модели" },
  { id: "gallery", label: "Галерея" },
  { id: "images", label: "Создать изображение" },
  { id: "video", label: "Создать видео" }
] as const;
export type ComposerSkill = (typeof COMPOSER_SKILLS)[number]["id"];
