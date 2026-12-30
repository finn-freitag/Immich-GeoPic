/** Storage key used in API key mode, where GeoPic has no separate users. */
export const API_KEY_USER_ID = "default";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Immich user ids are always lowercase UUIDs. */
export function isValidImmichUserId(id: unknown): id is string {
  return typeof id === "string" && UUID_PATTERN.test(id);
}

/**
 * Returns the id if it is safe to use as a folder name or settings key, and throws otherwise.
 * There is deliberately no fallback for a missing id: it must never end up in another user's data.
 */
export function toStorageKey(userId: string): string {
  if (userId === API_KEY_USER_ID || isValidImmichUserId(userId)) {
    return userId;
  }
  throw new Error("Invalid user id");
}
