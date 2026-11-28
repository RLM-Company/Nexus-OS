import type { ManagerWork } from "@cosmora/contracts";

const GOAL_MAX = 8000;

/**
 * Selling-site task goal for a completed game project task. The model receives
 * the game title and the original game brief, so the site promotes the same
 * game and stays inside the same project. The game sources themselves are not
 * modified and no executable game code is embedded into the site.
 */
export function sellingSiteGoal(gameWork: ManagerWork): string {
  const title = (gameWork.plan?.summary ?? gameWork.request.goal).trim().slice(0, 60);
  const brief = gameWork.request.goal.trim();
  return (
    `Продающий сайт к игре «${title}». Исходная задача игры: ${brief}. ` +
    `Разделы: описание игры и управление, ключевые особенности, раздел «Скачать игру» — ` +
    `укажи, что проект игры хранится в Kosmora Games этого проекта, без внешних ссылок на скачивание. ` +
    `Изображения — только встроенные data:-ресурсы или CSS-арт, без внешних файлов. ` +
    `Адаптивный дизайн в стиле игры, тот же язык, что в брифе.`
  ).slice(0, GOAL_MAX);
}
