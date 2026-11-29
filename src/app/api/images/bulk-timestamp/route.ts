import { NextRequest, NextResponse } from "next/server";
import { bulkUpdateDateTimes } from "@/lib/immich";
import { resolveAuth } from "@/lib/session";
import { updatePhotosTimestampInInternalGpx, InternalGpxTimestampUpdate } from "@/lib/internalGpx";
import { hasExplicitOffset } from "@/lib/timezone";

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveAuth(req);
    if (!ctx) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { updates } = body;

    if (!Array.isArray(updates) || updates.length === 0) {
      return NextResponse.json({ error: "No updates provided" }, { status: 400 });
    }

    // Validate and format updates
    const validatedUpdates: Array<{ id: string; dateTimeOriginal: string }> = [];
    const internalGpxUpdates: InternalGpxTimestampUpdate[] = [];

    for (const u of updates) {
      if (!u.id || !u.timestamp || Number.isNaN(new Date(u.timestamp).getTime())) {
        continue;
      }
      const iso = new Date(u.timestamp).toISOString();
      // Send the client's string to Immich when it carries an explicit UTC offset, so Immich
      // keeps the photo's local time zone; otherwise fall back to the UTC ISO string.
      validatedUpdates.push({ id: u.id, dateTimeOriginal: hasExplicitOffset(u.timestamp) ? u.timestamp : iso });
      const prevMs = typeof u.previousTimestamp === "string" ? Date.parse(u.previousTimestamp) : NaN;
      internalGpxUpdates.push(
        Number.isNaN(prevMs)
          ? { id: u.id, timestamp: iso }
          : { id: u.id, deltaMs: Date.parse(iso) - prevMs }
      );
    }

    if (validatedUpdates.length === 0) {
      return NextResponse.json({ error: "No valid timestamp updates found" }, { status: 400 });
    }

    const result = await bulkUpdateDateTimes(ctx.auth, validatedUpdates);
    const succeeded = new Set(result.succeededIds);
    const succeededGpxUpdates = internalGpxUpdates.filter((u) => succeeded.has(u.id));
    if (succeededGpxUpdates.length > 0) {
      await updatePhotosTimestampInInternalGpx(ctx.user?.id, succeededGpxUpdates);
    }

    return NextResponse.json({
      success: result.failed === 0 && validatedUpdates.length === updates.length,
      updated: result.success,
      failed: updates.length - result.success,
      updatedIds: result.succeededIds,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Bulk timestamp update failed";
    console.error("Bulk timestamp update error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
