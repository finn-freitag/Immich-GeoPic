import { NextRequest, NextResponse } from "next/server";
import { getProfileImageStream } from "@/lib/immich";
import { resolveAuth } from "@/lib/session";
import { isValidImmichUserId } from "@/lib/userId";

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveAuth(req);
    if (!ctx) {
      return new NextResponse(null, { status: 401 });
    }

    // Ignore anything that isn't a user id, since it becomes part of the Immich request path
    const queryUserId = req.nextUrl.searchParams.get("userId");
    const userId = isValidImmichUserId(queryUserId) ? queryUserId : ctx.user?.id;

    const streamResult = await getProfileImageStream(ctx.auth, userId);
    if (!streamResult || !streamResult.body) {
      return new NextResponse(null, { status: 404 });
    }

    return new NextResponse(streamResult.body, {
      status: 200,
      headers: {
        "Content-Type": streamResult.contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error("Profile image proxy error:", err);
    return new NextResponse(null, { status: 500 });
  }
}
