import { NextRequest, NextResponse } from "next/server";
import { getImmichUrl, ImmichAuth, ImmichUser, isImmichUrlFixed, isImmichUrlMissing } from "./immich";
import crypto from "crypto";
import fsSync from "fs";
import path from "path";
import { getDataDir } from "./settings";
import { API_KEY_USER_ID, isValidImmichUserId } from "./userId";

export const SESSION_COOKIE_NAME = "geopic_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export type ServerSession = {
  id: string;
  immichToken: string;
  user: ImmichUser;
  immichUrl?: string;
  createdAt: number;
  expiresAt: number;
};

// Global session store to persist across Next.js re-evaluations
const globalSessions = globalThis as unknown as {
  _geopic_sessions?: Map<string, ServerSession>;
};

if (!globalSessions._geopic_sessions) {
  globalSessions._geopic_sessions = new Map<string, ServerSession>();
}

const sessionStore = globalSessions._geopic_sessions;

/*
 * Sessions are persisted to <data>/sessions.json (mode 0600) so that container restarts
 * do not log every user out. The file contains Immich access tokens and therefore must
 * stay inside the private data volume.
 */
function getSessionsFilePath(): string {
  return path.join(getDataDir(), "sessions.json");
}

const globalSessionFlags = globalThis as unknown as { _geopic_sessions_loaded?: boolean };

function loadPersistedSessions(): void {
  if (globalSessionFlags._geopic_sessions_loaded) return;
  globalSessionFlags._geopic_sessions_loaded = true;
  try {
    const raw = fsSync.readFileSync(getSessionsFilePath(), "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const s of parsed as ServerSession[]) {
      if (s && typeof s.id === "string" && typeof s.immichToken === "string" && s.expiresAt > now) {
        sessionStore.set(s.id, s);
      }
    }
  } catch {
    // no persisted sessions yet
  }
}

function persistSessions(): void {
  const filePath = getSessionsFilePath();
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    const now = Date.now();
    for (const [id, s] of sessionStore) {
      if (s.expiresAt <= now) sessionStore.delete(id);
    }
    fsSync.mkdirSync(getDataDir(), { recursive: true });
    fsSync.writeFileSync(tempPath, JSON.stringify(Array.from(sessionStore.values())), {
      encoding: "utf-8",
      mode: 0o600,
    });
    fsSync.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      fsSync.unlinkSync(tempPath);
    } catch {
      // ignore
    }
    console.error("[GeoPic Auth] Failed to persist sessions:", err);
  }
}

export function isApiKeyMode(): boolean {
  return !!process.env.IMMICH_API_KEY && process.env.IMMICH_API_KEY.trim().length > 0;
}

export function createSession(immichToken: string, user: ImmichUser, immichUrl?: string): string {
  loadPersistedSessions();
  const sessionId = crypto.randomUUID();
  const now = Date.now();

  sessionStore.set(sessionId, {
    id: sessionId,
    immichToken,
    user,
    immichUrl,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  persistSessions();

  return sessionId;
}

/**
 * A session only counts if it was created by the configured Immich server. Otherwise sessions
 * from a server that a visitor chose earlier, with whatever user id it reported, would stay valid.
 */
function isTrustedSession(session: ServerSession): boolean {
  if (!isValidImmichUserId(session.user?.id) || isImmichUrlMissing()) return false;
  return !isImmichUrlFixed() || session.immichUrl === getImmichUrl();
}

export function getSession(sessionId: string): ServerSession | null {
  loadPersistedSessions();
  const session = sessionStore.get(sessionId);
  if (!session) return null;

  if (Date.now() > session.expiresAt) {
    sessionStore.delete(sessionId);
    persistSessions();
    return null;
  }

  if (!isTrustedSession(session)) return null;

  return session;
}

export function deleteSession(sessionId: string): { immichToken: string; immichUrl?: string } | null {
  loadPersistedSessions();
  const session = sessionStore.get(sessionId);
  if (session) {
    sessionStore.delete(sessionId);
    persistSessions();
    return { immichToken: session.immichToken, immichUrl: session.immichUrl };
  }
  return null;
}

export type AuthContext = {
  auth: ImmichAuth;
  user?: ImmichUser;
  /** Key under which this user's GeoPic data is stored */
  userId: string;
  mode: "apikey" | "login";
  sessionId?: string;
};

export async function resolveAuth(req: NextRequest): Promise<AuthContext | null> {
  // Mode 1: Zero-Auth Direct API Key Mode
  if (isApiKeyMode()) {
    return {
      auth: { apiKey: process.env.IMMICH_API_KEY!.trim() },
      userId: API_KEY_USER_ID,
      mode: "apikey",
    };
  }

  // Mode 2: User Login Mode
  // 1. Try Authorization header (Bearer <sessionId>)
  const authHeader = req.headers.get("authorization");
  let sessionId: string | null = null;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    sessionId = authHeader.substring(7).trim();
  }

  // 2. Try cookie
  if (!sessionId) {
    sessionId = req.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
  }

  // Note: session ids are intentionally NOT accepted from query parameters, since URLs end up
  // in proxy/access logs and browser history. <img> requests authenticate via the cookie.

  if (!sessionId) {
    return null;
  }

  const session = getSession(sessionId);
  if (!session) {
    return null;
  }

  return {
    auth: { token: session.immichToken, baseUrl: session.immichUrl },
    user: session.user,
    userId: session.user.id,
    mode: "login",
    sessionId: session.id,
  };
}

export function attachSessionCookie(req: NextRequest, res: NextResponse, sessionId: string): void {
  const isHttps =
    req.headers.get("x-forwarded-proto") === "https" ||
    req.nextUrl.protocol === "https:" ||
    process.env.COOKIE_SECURE === "true";

  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: sessionId,
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export function clearSessionCookie(req: NextRequest, res: NextResponse): void {
  const isHttps =
    req.headers.get("x-forwarded-proto") === "https" ||
    req.nextUrl.protocol === "https:" ||
    process.env.COOKIE_SECURE === "true";

  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
