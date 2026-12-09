type Notice = {
  read: boolean;
  priority?: "action_required" | "normal";
};

/** Promote unread actionable events within the already authorized, bounded feed. */
export function prioritizeNotifications<T extends Notice>(items: readonly T[]): T[] {
  const score = (item: T) => Number(!item.read && item.priority === "action_required");
  return [...items].sort((a, b) => score(b) - score(a));
}
