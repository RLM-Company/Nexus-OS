export const COMPOSER_SKILLS = [
  { id: "files", label: "Анализ файлов" },
  { id: "images", label: "Создать изображение" },
  { id: "research", label: "Deep Research" },
  { id: "presentations", label: "Презентации" },
  { id: "sites", label: "Сайты" },
  { id: "games", label: "Games" },
  { id: "video", label: "Создать видео" }
] as const;
export type ComposerSkill = (typeof COMPOSER_SKILLS)[number]["id"];
