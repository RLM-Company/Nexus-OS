/**
 * Legacy media calls retain exclusive per-owner admission.
 * Only explicitly admitted Studio image jobs may share an owner's slots.
 * This is a process-local admission boundary, not a distributed queue.
 */
export const IMAGE_STUDIO_GLOBAL_SLOTS = 4;
export const IMAGE_STUDIO_MAX_OWNER_SLOTS = 4;

export function studioImageSlots(value: number | undefined): number {
  const count = value ?? 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > IMAGE_STUDIO_MAX_OWNER_SLOTS)
    throw Error("INVALID_IMAGE_STUDIO_CONCURRENCY");
  return count;
}

type Active = { owner: string; studioImage: boolean };
export function canAdmitMedia(
  owner: string,
  active: readonly Active[],
  persistedActiveCount: number,
  studioImage: boolean,
  ownerSlots: number
): boolean {
  if (active.length >= IMAGE_STUDIO_GLOBAL_SLOTS) return false;
  const owned = active.filter((entry) => entry.owner === owner);
  // An unexplained persisted active job cannot be bypassed.
  if (persistedActiveCount > owned.length) return false;
  if (!studioImage) return owned.length === 0;
  return owned.length < ownerSlots && owned.every((entry) => entry.studioImage);
}
