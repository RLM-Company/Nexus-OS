import type { ChatBranchList } from "@cosmora/contracts";

/** Parent references must be members of the returned family; malformed cycles never loop. */
export function conversationTree(family: ChatBranchList) {
  type Item = ChatBranchList["items"][number];
  const byId = new Map(family.items.map((item) => [item.chat_id, item]));
  const children = new Map<string, Item[]>();
  for (const item of byId.values()) {
    if (
      item.parent_chat_id &&
      byId.has(item.parent_chat_id) &&
      item.parent_chat_id !== item.chat_id
    ) {
      const siblings = children.get(item.parent_chat_id) ?? [];
      siblings.push(item);
      children.set(item.parent_chat_id, siblings);
    }
  }
  const seen = new Set<string>();
  const result: { item: Item; depth: number }[] = [];
  const visit = (item: Item, depth: number) => {
    if (seen.has(item.chat_id)) return;
    seen.add(item.chat_id);
    result.push({ item, depth });
    for (const child of children.get(item.chat_id) ?? []) visit(child, depth + 1);
  };
  const root = byId.get(family.root_chat_id);
  if (root) visit(root, 0);
  for (const item of byId.values())
    if (!item.parent_chat_id || !byId.has(item.parent_chat_id)) visit(item, 0);
  for (const item of byId.values()) visit(item, 0);
  return result;
}
