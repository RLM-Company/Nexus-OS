import type { WorkDag } from "@cosmora/contracts";

export const statuses: Record<WorkDag["nodes"][number]["status"], string> = {
  pending: "Ожидает",
  blocked: "Заблокирована",
  running: "В работе",
  completed: "Завершена",
  failed: "Ошибка",
  cancelled: "Отменена"
};
