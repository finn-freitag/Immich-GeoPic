import { NextRequest, NextResponse } from "next/server";
import {
  getImmichUrl,
  IMMICH_URL_MISSING_MESSAGE,
  isImmichUrlFixed,
  isImmichUrlMissing,
  loginToImmich,
} from "@/lib/immich";
import { attachSessionCookie, createSession, isApiKeyMode } from "@/lib/session";

export async function GET() {
  const serverUrlMissing = isImmichUrlMissing();
  const serverUrlFixed = isImmichUrlFixed() || serverUrlMissing;
  return NextResponse.json({
    // Don't reveal the configured (possibly internal) URL to unauthenticated clients
    defaultServerUrl: serverUrlFixed ? undefined : getImmichUrl(),
    serverUrlFixed,
    configError: serverUrlMissing ? IMMICH_URL_MISSING_MESSAGE : undefined,
    isApiKeyMode: isApiKeyMode(),
  });
}

export async function POST(req: NextRequest) {
  try {
    if (isApiKeyMode()) {
      return NextResponse.json({
        success: true,
        message: "Instance is operating in API key mode; login is not required.",
      });
    }

    if (isImmichUrlMissing()) {
      return NextResponse.json({ error: IMMICH_URL_MISSING_MESSAGE }, { status: 503 });
    }

    const body = await req.json();
    const { email, password, serverUrl } = body;

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required" },
        { status: 400 }
      );
    }

    const { accessToken, user, immichUrl } = await loginToImmich(
      email,
      password,
      isImmichUrlFixed() ? undefined : serverUrl
    );
    const sessionId = createSession(accessToken, user, immichUrl);

    console.log(
      `[GeoPic Auth] Login successful for user: ${user.email} (session: ${sessionId.substring(0, 8)}..., url: ${immichUrl})`
    );

    const res = NextResponse.json({
      success: true,
      user,
      token: sessionId,
      immichUrl,
    });

    attachSessionCookie(req, res, sessionId);
    return res;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Authentication failed";
    console.error("[GeoPic Auth] Login failed:", message);
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
