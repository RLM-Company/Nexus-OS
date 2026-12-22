/** Bounded, reload-safe draft text for Agent Studio. Keyed by room/profile/tool
 * identity; the value is untrusted text and is never interpreted as a command. */
const KEY = "kosmora:studio-agent-drafts:v1";
const MAX_VALUE = 20_000;
const MAX_KEYS = 200;
const ROOM_KEY = /^[A-Za-z0-9_.:@/-]{1,160}$/u;
const validRoom = (key: string) =>
  ROOM_KEY.test(key) && !key.includes("..") && !key.startsWith("/");

/** Persist only confirmed owner scopes. Unverified rooms use the in-memory map. */
export function studioDraftRoom(
  owner: string | null | undefined,
  project: string | null,
  chat: string | null | undefined,
  tool: string
): string | null {
  if (!owner || !(owner === "local" || /^[a-f0-9]{64}$/.test(owner))) return null;
  if (![project, chat, tool].every((part) => part == null || /^[A-Za-z0-9_-]+$/.test(part)))
    return null;
  const key = [owner, project ?? "", chat ?? "", tool].join(":");
  return validRoom(key) ? key : null;
}

type Stored = Record<string, string>;

function read(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_KEYS) return {};
    const result: Stored = {};
    for (const [key, text] of entries) {
      if (validRoom(key) && typeof text === "string" && text.length <= MAX_VALUE)
        result[key] = text;
    }
    return result;
  } catch {
    return {};
  }
}

export function readStudioAgentDraft(roomKey: string | undefined): string {
  if (!roomKey || !validRoom(roomKey)) return "";
  const stored = read();
  return Object.hasOwn(stored, roomKey) ? (stored[roomKey] ?? "") : "";
}

export function writeStudioAgentDraft(roomKey: string | undefined, text: string): void {
  if (!roomKey || !validRoom(roomKey)) return;
  try {
    const current = read();
    if (text) {
      if (!Object.hasOwn(current, roomKey) && Object.keys(current).length >= MAX_KEYS) return;
      current[roomKey] = text.slice(0, MAX_VALUE);
    } else {
      delete current[roomKey];
    }
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Quota or privacy-mode failures must never break the composer.
  }
}

export const STUDIO_MEDIA_PREFIX = "kosmora:studio-settings:";

/** A chat can move between projects before it becomes confidential. Remove only
 * that owner's copies, including those under a previous project key. */
export function clearStudioChatDrafts(
  owner: string,
  chat: string,
  memory: Map<string, string>
): void {
  if (!chat || !studioDraftRoom(owner, null, chat, "research")) return;
  const matches = (key: string) => {
    const parts = key.split(":");
    return parts.length === 4 && parts[0] === owner && parts[2] === chat;
  };
  for (const key of memory.keys()) if (matches(key)) memory.delete(key);
  try {
    const stored = read();
    const keys = Object.keys(stored).filter(matches);
    if (keys.length) {
      for (const key of keys) delete stored[key];
      if (Object.keys(stored).length) localStorage.setItem(KEY, JSON.stringify(stored));
      else localStorage.removeItem(KEY);
    }
  } catch {
    // Session drafts still need clearing if persistent storage is blocked.
  }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(STUDIO_MEDIA_PREFIX) && matches(key.slice(STUDIO_MEDIA_PREFIX.length)))
        sessionStorage.removeItem(key);
    }
  } catch {
    // Confidential rooms do not restore drafts, even if the browser blocks storage.
  }
}
