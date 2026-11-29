import { NextRequest, NextResponse } from "next/server";
import { bulkUpdateLocations } from "@/lib/immich";
import { resolveAuth } from "@/lib/session";
import { addClearedLocation, removeClearedLocation } from "@/lib/clearedStorage";
import { removePhotosFromInternalGpx } from "@/lib/internalGpx";

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveAuth(req);
    if (!ctx) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { updates, deleteIds } = body;

    // Bulk remove coordinates
    if (Array.isArray(deleteIds) && deleteIds.length > 0) {
      await addClearedLocation(ctx.user?.id, deleteIds);
      await removePhotosFromInternalGpx(ctx.user?.id, deleteIds);
      return NextResponse.json({
        success: true,
        removed: deleteIds.length,
      });
    }

    if (!Array.isArray(updates) || updates.length === 0) {
      return NextResponse.json({ error: "No updates provided" }, { status: 400 });
    }

    const validUpdates = updates.filter(
      (u: { id?: unknown; coords?: { lat?: unknown; lng?: unknown } }) =>
        u &&
        typeof u.id === "string" &&
        u.id &&
        u.coords &&
        typeof u.coords.lat === "number" &&
        typeof u.coords.lng === "number" &&
        Number.isFinite(u.coords.lat) &&
        Number.isFinite(u.coords.lng)
    );

    const result = await bulkUpdateLocations(ctx.auth, validUpdates);
    if (result.succeededIds.length > 0) {
      await removeClearedLocation(ctx.user?.id, result.succeededIds);
    }

    return NextResponse.json({
      success: result.failed === 0 && validUpdates.length === updates.length,
      updated: result.success,
      failed: updates.length - result.success,
      updatedIds: result.succeededIds,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Bulk update failed";
    console.error("Bulk update error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
