import type { ProjectContextItem } from "@cosmora/core";
import type { ProjectStore, ProjectMemoryStore, GeneralChatStore } from "@cosmora/db";

export interface ProjectChatContextStores {
  chats: GeneralChatStore;
  projects: ProjectStore;
  memory: ProjectMemoryStore;
}

const MAX_ITEMS = 8;
const MAX_TEXT = 600;
const clip = (text: string): string => text.trim().slice(0, MAX_TEXT);

/** Project materials and owner-authorized memory for a non-confidential chat. */
export function projectChatContext(
  chatId: string,
  ownerId: string,
  stores: ProjectChatContextStores
): ProjectContextItem[] {
  const chat = stores.chats.getChat(chatId, ownerId);
  if (!chat || !chat.project_id || chat.confidential) return [];
  const projectId = chat.project_id;
  const project = stores.projects.getProject(projectId, ownerId);
  if (!project) return [];
  const items: ProjectContextItem[] = [];

  const materials = stores.projects.getMaterials(projectId, ownerId);
  if (materials?.instructions.trim())
    items.push({
      text: clip(materials.instructions),
      source: `материалы проекта / инструкции v${materials.version}`
    });
  for (const attachment of materials?.attachments ?? [])
    items.push({
      text: clip(`${attachment.name}: ${attachment.content}`),
      source: `материалы проекта / файл ${attachment.name}`
    });

  const settings = stores.chats.contextMemory.settings({ kind: "chat", id: chatId }, ownerId);
  if (!settings.enabled) return items.slice(0, MAX_ITEMS);

  const entries =
    project.status === "ACTIVE" && settings.project_ids.includes(projectId)
      ? stores.memory.list(projectId, ownerId)
      : [];
  for (const entry of entries.slice(0, MAX_ITEMS)) {
    items.push({
      text: clip(`${entry.title}: ${entry.content}`),
      source: `память проекта / ${entry.source.kind}: ${entry.source.reference}`
    });
  }

  // Договорённости из ДРУГИХ чатов проекта (не конфиденциальных): последние
  // сообщения пользователя с явной ссылкой на чат-источник.
  const siblings = stores.chats
    .listChats(ownerId, false, projectId)
    .filter((sibling) => sibling.id !== chatId && settings.source_chat_ids.includes(sibling.id));
  for (const sibling of siblings.slice(0, MAX_ITEMS)) {
    const detail = stores.chats.getChat(sibling.id, ownerId);
    if (!detail || detail.confidential) continue;
    const excluded = new Set(stores.chats.workspace.context(sibling.id, ownerId).excluded_ids);
    const last = stores.chats
      .listMessages(sibling.id, ownerId)
      .findLast(
        (message) => message.role === "user" && message.content.trim() && !excluded.has(message.id)
      );
    if (last)
      items.push({
        text: clip(last.content),
        source: `чат проекта «${sibling.title}» (${sibling.id}, сообщение ${last.id})`
      });
  }
  return items.slice(0, MAX_ITEMS);
}
