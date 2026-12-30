import { IMMICH_URL_MISSING_MESSAGE, isImmichUrlMissing } from "./lib/immich";

/** Runs once when the server starts. */
export function register(): void {
  if (isImmichUrlMissing()) {
    console.error(`[GeoPic] ERROR: ${IMMICH_URL_MISSING_MESSAGE}`);
  }
}
