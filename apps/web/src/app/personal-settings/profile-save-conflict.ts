/** HTTP error from the settings endpoint, carrying the status for conflict recovery. */
export class SettingsHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "SettingsHttpError";
  }
}

/**
 * Result of a profile-settings save attempt. Pure decisions so the UI can be
 * tested without network, storage or React.
 */
export type ProfileSettingsShape = { version: number } & Record<string, unknown>;

/** Only changed fields express this save's intent; unrelated stale fields do not. */
export function profileSaveIntent<T extends ProfileSettingsShape>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => key !== "version" && !Object.is(before[key], value)
    )
  ) as Partial<T>;
}

export type ProfileSaveFailure = { retryWithFreshVersion: boolean; notice: string };

/**
 * Decide what a failed save means. HTTP 409 is a version conflict: the server
 * already has newer settings. The caller must retry once against the freshly
 * reloaded version and must never reuse the stale `expected_version`.
 */
export function classifyProfileSaveFailure(status: number, message: string): ProfileSaveFailure {
  if (status === 409)
    return {
      retryWithFreshVersion: true,
      notice:
        "Настройки изменились в другой сессии. Загружена актуальная версия — повторите сохранение."
    };
  return {
    retryWithFreshVersion: false,
    notice: message || "Не удалось сохранить. Обновите страницу и повторите."
  };
}

/**
 * Build the retry payload from the authoritative server snapshot while
 * preserving exactly the field the user intended to change.
 */
export function retryProfilePayload<T extends ProfileSettingsShape>(
  fresh: T,
  intended: Partial<T>
): T {
  return { ...fresh, ...intended };
}

/**
 * True when a save attempt is still worth retrying: one retry, fresh version,
 * and the intended field differs from the server value.
 */
export function shouldRetryProfileSave<T extends ProfileSettingsShape>(
  attempts: number,
  fresh: T,
  intended: Partial<T>
): boolean {
  if (attempts >= 1) return false;
  return Object.entries(intended).some(([key, value]) => fresh[key] !== value);
}
