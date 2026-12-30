import { isValidImmichUserId } from "./userId";

export type ImmichAuth = {
  token?: string;
  apiKey?: string;
  baseUrl?: string;
};

export type ImmichUser = {
  id: string;
  email: string;
  name: string;
  profileImagePath?: string | null;
  isAdmin?: boolean;
};

export type ImmichAsset = {
  id: string;
  originalFileName: string;
  fileCreatedAt: string;
  dateTimeOriginal?: string | null;
  localDateTime?: string | null;
  exifInfo?: {
    dateTimeOriginal?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    city?: string | null;
    country?: string | null;
    timeZone?: string | null;
    make?: string | null;
    model?: string | null;
  } | null;
};

/**
 * True when IMMICH_URL is set in the environment. The Immich server is then fixed:
 * user-supplied URLs are ignored, so the server can't be used to send requests
 * to arbitrary hosts (SSRF).
 */
export function isImmichUrlFixed(): boolean {
  return !!process.env.IMMICH_URL && process.env.IMMICH_URL.trim().length > 0;
}

export const IMMICH_URL_MISSING_MESSAGE =
  "IMMICH_URL is not set. Set it to the URL of your Immich server (e.g. http://immich-server:2283) and restart GeoPic.";

/**
 * True when IMMICH_URL is required but not set. Only local development (`npm run dev`) works
 * without it: whoever chooses the server also controls which user it reports, so letting
 * visitors choose would give them access to other users' data.
 */
export function isImmichUrlMissing(): boolean {
  return process.env.NODE_ENV === "production" && !isImmichUrlFixed();
}

export function getImmichUrl(customUrl?: string): string {
  if (isImmichUrlMissing()) {
    throw new Error(IMMICH_URL_MISSING_MESSAGE);
  }
  const configured = isImmichUrlFixed() ? process.env.IMMICH_URL : undefined;
  let url = configured || customUrl || "http://localhost:2283";
  url = url.trim().replace(/\/+$/, "");
  if (url.endsWith("/api")) {
    url = url.slice(0, -4).replace(/\/+$/, "");
  }
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = `http://${url}`;
  }
  return url;
}

export function getAuthHeaders(auth: ImmichAuth): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (auth.apiKey) {
    headers["x-api-key"] = auth.apiKey;
  } else if (auth.token) {
    headers["Authorization"] = `Bearer ${auth.token}`;
  }
  return headers;
}

const updateMethodCache = new Map<string, "PUT" | "PATCH">();

/**
 * Immich 4 replaced `PUT` with `PATCH` for asset updates, older servers only know `PUT`.
 * Pick the method from the server version and cache it for a few minutes per server.
 */
async function getAssetUpdateMethod(baseUrl: string): Promise<"PUT" | "PATCH"> {
  const cached = updateMethodCache.get(baseUrl);
  if (cached) return cached;

  const res = await fetch(`${baseUrl}/api/server/version`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to read Immich server version (${res.status})`);
  }
  const { major } = await res.json();
  const method = Number(major) >= 4 ? "PATCH" : "PUT";

  updateMethodCache.set(baseUrl, method);
  // Forget after five minutes, so an upgraded Immich server is picked up without a restart
  setTimeout(() => updateMethodCache.delete(baseUrl), 5 * 60 * 1000).unref?.();

  return method;
}

export async function loginToImmich(
  email: string,
  password: string,
  serverUrl?: string
): Promise<{
  accessToken: string;
  user: ImmichUser;
  immichUrl: string;
}> {
  const baseUrl = getImmichUrl(serverUrl);
  let res: Response;
  const targetUrl = `${baseUrl}/api/auth/login`;

  try {
    res = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Immich API] Connection to ${targetUrl} failed:`, msg);
    throw new Error(
      `Unable to reach Immich at ${baseUrl}. Ensure IMMICH_URL is accessible from the container: ${msg}`
    );
  }

  if (!res.ok) {
    const errorText = await res.text();
    let parsedMessage = "";
    try {
      const errorJson = JSON.parse(errorText);
      if (errorJson.message) {
        parsedMessage = Array.isArray(errorJson.message)
          ? errorJson.message.join(", ")
          : String(errorJson.message);
      }
    } catch {
      if (
        errorText.includes("<html") ||
        errorText.includes("<!DOCTYPE") ||
        errorText.includes("<body")
      ) {
        const titleMatch = errorText.match(/<title>(.*?)<\/title>/i);
        const title = titleMatch ? titleMatch[1].trim() : `${res.status} Not Found`;
        parsedMessage = `Immich endpoint (${targetUrl}) returned an HTML error page ("${title}"). Please check that IMMICH_URL points directly to your Immich server instance (e.g. http://immich-server:2283 or your Immich subdomain).`;
      } else {
        parsedMessage = errorText.slice(0, 250);
      }
    }
    throw new Error(parsedMessage || `Immich login failed with status ${res.status}`);
  }

  const data = await res.json();
  const userId = data.userId || data.id;
  if (typeof data.accessToken !== "string" || !data.accessToken || !isValidImmichUserId(userId)) {
    throw new Error("Immich returned an invalid login response");
  }

  return {
    accessToken: data.accessToken,
    user: {
      id: userId,
      email: data.userEmail || email,
      name: data.name || email.split("@")[0],
      profileImagePath: data.profileImagePath,
      isAdmin: !!data.isAdmin,
    },
    immichUrl: baseUrl,
  };
}

export async function logoutFromImmich(token: string, serverUrl?: string): Promise<void> {
  try {
    const baseUrl = getImmichUrl(serverUrl);
    await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (err) {
    console.error("Immich logout error:", err);
  }
}

export async function getCurrentUser(auth: ImmichAuth): Promise<ImmichUser> {
  const baseUrl = getImmichUrl(auth.baseUrl);
  const res = await fetch(`${baseUrl}/api/users/me`, {
    headers: getAuthHeaders(auth),
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch current user (${res.status})`);
  }

  const data = await res.json();
  return {
    id: data.id,
    email: data.email,
    name: data.name || data.email,
    profileImagePath: data.profileImagePath,
    isAdmin: !!data.isAdmin,
  };
}

export async function getProfileImageStream(
  auth: ImmichAuth,
  userId?: string
): Promise<{
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
} | null> {
  const baseUrl = getImmichUrl(auth.baseUrl);

  let targetUserId = userId;
  if (!targetUserId || targetUserId === "apikey-user") {
    try {
      const user = await getCurrentUser(auth);
      if (!user?.id) {
        return null;
      }
      targetUserId = user.id;
    } catch (err) {
      console.warn("[getProfileImageStream] Failed to resolve current user:", err);
      return null;
    }
  }

  try {
    const res = await fetch(`${baseUrl}/api/users/${targetUserId}/profile-image`, {
      headers: getAuthHeaders(auth),
    });

    if (res.ok && res.body) {
      return {
        body: res.body,
        contentType: res.headers.get("content-type") || "image/jpeg",
      };
    }
  } catch (err) {
    console.error(`[getProfileImageStream] Error fetching profile image for ${targetUserId}:`, err);
  }

  // Fallback in case a specific Immich deployment uses /api/users/me/profile-image
  if (targetUserId !== "me") {
    try {
      const fallbackRes = await fetch(`${baseUrl}/api/users/me/profile-image`, {
        headers: getAuthHeaders(auth),
      });
      if (fallbackRes.ok && fallbackRes.body) {
        return {
          body: fallbackRes.body,
          contentType: fallbackRes.headers.get("content-type") || "image/jpeg",
        };
      }
    } catch {
      // Ignore fallback error
    }
  }

  return null;
}

export async function searchAssets(
  auth: ImmichAuth,
  params: {
    startDate?: string;
    endDate?: string;
    page?: number;
    size?: number;
  }
): Promise<{ items: ImmichAsset[]; total: number }> {
  const baseUrl = getImmichUrl(auth.baseUrl);
  const pageSize = Math.min(params.size || 1000, 1000);
  const bodyPayload: Record<string, unknown> = {
    type: "IMAGE",
    withExif: true,
    size: pageSize,
    page: params.page || 1,
  };

  if (params.startDate && params.startDate.trim() !== "") {
    const raw = params.startDate.includes("T") ? params.startDate.split("T")[0] : params.startDate.trim();
    const startDateObj = new Date(`${raw}T00:00:00.000Z`);
    if (!Number.isNaN(startDateObj.getTime())) {
      // Buffer 24h earlier in UTC to capture photos taken across timezones (up to UTC+14)
      startDateObj.setDate(startDateObj.getDate() - 1);
      bodyPayload.takenAfter = startDateObj.toISOString();
    } else {
      bodyPayload.takenAfter = new Date(params.startDate).toISOString();
    }
  }
  if (params.endDate && params.endDate.trim() !== "") {
    const raw = params.endDate.includes("T") ? params.endDate.split("T")[0] : params.endDate.trim();
    const endDateObj = new Date(`${raw}T23:59:59.999Z`);
    if (!Number.isNaN(endDateObj.getTime())) {
      // Buffer 24h later in UTC to capture photos taken across timezones (down to UTC-12)
      endDateObj.setDate(endDateObj.getDate() + 1);
      bodyPayload.takenBefore = endDateObj.toISOString();
    } else {
      bodyPayload.takenBefore = new Date(params.endDate).toISOString();
    }
  }

  const res = await fetch(`${baseUrl}/api/search/metadata`, {
    method: "POST",
    headers: {
      ...getAuthHeaders(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(bodyPayload),
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Failed to search Immich assets (${res.status}): ${errorText}`);
  }

  const data = await res.json();

  // Immich can return { assets: { items: [...], total: N } } or { items: [...], total: N } or array directly
  let items: ImmichAsset[] = [];
  let total = 0;

  if (data?.assets?.items && Array.isArray(data.assets.items)) {
    items = data.assets.items;
    total = data.assets.total ?? items.length;
  } else if (data?.items && Array.isArray(data.items)) {
    items = data.items;
    total = data.total ?? items.length;
  } else if (Array.isArray(data)) {
    items = data;
    total = data.length;
  }

  // If no explicit page was requested and page 1 was full (or nextPage is indicated),
  // paginate to fetch all remaining pages until all assets are retrieved (up to 50,000)
  const maxAssets = 50000;
  if (!params.page) {
    let currentPage = 1;
    // Newer servers return an opaque cursor, which replaces the deprecated page number
    let cursor: string | null = data?.assets?.nextCursor ?? null;
    const nextPageIndicator = data?.assets?.nextPage ?? data?.nextPage ?? null;
    let hasMore = cursor != null || nextPageIndicator != null || items.length === pageSize;

    while (hasMore && items.length < maxAssets) {
      currentPage++;
      try {
        const nextRes = await fetch(`${baseUrl}/api/search/metadata`, {
          method: "POST",
          headers: {
            ...getAuthHeaders(auth),
            "Content-Type": "application/json",
          },
          body: JSON.stringify(
            cursor
              ? { ...bodyPayload, page: undefined, cursor }
              : { ...bodyPayload, page: currentPage }
          ),
        });

        if (!nextRes.ok) {
          console.warn(`[searchAssets] Page ${currentPage} returned status ${nextRes.status}`);
          break;
        }

        const nextData = await nextRes.json();
        let nextItems: ImmichAsset[] = [];
        if (nextData?.assets?.items && Array.isArray(nextData.assets.items)) {
          nextItems = nextData.assets.items;
        } else if (nextData?.items && Array.isArray(nextData.items)) {
          nextItems = nextData.items;
        } else if (Array.isArray(nextData)) {
          nextItems = nextData;
        }

        const usedCursor = cursor != null;
        cursor = nextData?.assets?.nextCursor ?? null;

        if (nextItems.length === 0 && !cursor) {
          break;
        }

        items.push(...nextItems);

        // Determine if another page exists:
        // 1. Explicit nextPage property returned by Immich
        // 2. Or exactly a full page (1,000 items) returned, indicating more may follow
        const next = nextData?.assets?.nextPage ?? nextData?.nextPage ?? null;
        if (usedCursor) {
          hasMore = cursor != null;
        } else if (next != null) {
          hasMore = true;
        } else if (nextItems.length === pageSize) {
          hasMore = true;
        } else {
          hasMore = false;
        }
      } catch (err) {
        console.warn(`[searchAssets] Failed to fetch page ${currentPage}:`, err);
        break;
      }
    }
  }

  return { items, total: items.length };
}

export async function getAssetThumbnailStream(
  auth: ImmichAuth,
  assetId: string,
  size: "thumbnail" | "preview" = "thumbnail"
): Promise<{
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
} | null> {
  const baseUrl = getImmichUrl(auth.baseUrl);
  const res = await fetch(`${baseUrl}/api/assets/${assetId}/thumbnail?size=${size}`, {
    headers: getAuthHeaders(auth),
  });

  if (!res.ok || !res.body) {
    return null;
  }

  return {
    body: res.body,
    contentType: res.headers.get("content-type") || "image/webp",
  };
}

export async function updateAssetLocation(
  auth: ImmichAuth,
  assetId: string,
  coords: { lat: number; lng: number } | null
): Promise<void> {
  // Immich API rejects null coordinates with 400 Bad Request.
  // Clearing coordinates is handled inside GeoPic.
  if (!coords) {
    return;
  }

  const baseUrl = getImmichUrl(auth.baseUrl);
  const method = await getAssetUpdateMethod(baseUrl);
  const latitude = coords.lat;
  const longitude = coords.lng;

  // The single asset endpoint /api/assets/:id is primary in Immich
  const singleRes = await fetch(`${baseUrl}/api/assets/${assetId}`, {
    method,
    headers: {
      ...getAuthHeaders(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      latitude,
      longitude,
    }),
  });

  if (singleRes.ok) return;

  // Fallback to bulk update endpoint /api/assets if needed
  const bulkRes = await fetch(`${baseUrl}/api/assets`, {
    method,
    headers: {
      ...getAuthHeaders(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ids: [assetId],
      latitude,
      longitude,
    }),
  });

  if (!bulkRes.ok) {
    const errorText = await singleRes.text();
    throw new Error(`Failed to update asset location (${singleRes.status}): ${errorText}`);
  }
}

export async function bulkUpdateLocations(
  auth: ImmichAuth,
  updates: Array<{ id: string; coords: { lat: number; lng: number } }>
): Promise<{ success: number; failed: number; succeededIds: string[] }> {
  let success = 0;
  let failed = 0;
  const succeededIds: string[] = [];

  // Concurrently update with small batches
  const batchSize = 5;
  for (let i = 0; i < updates.length; i += batchSize) {
    const batch = updates.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (u) => {
        try {
          await updateAssetLocation(auth, u.id, u.coords);
          success++;
          succeededIds.push(u.id);
        } catch (err) {
          console.error(`Failed to update asset ${u.id}:`, err);
          failed++;
        }
      })
    );
  }

  return { success, failed, succeededIds };
}

export async function updateAssetDateTime(
  auth: ImmichAuth,
  assetId: string,
  dateTimeOriginal: string
): Promise<void> {
  const baseUrl = getImmichUrl(auth.baseUrl);
  const method = await getAssetUpdateMethod(baseUrl);

  // Try bulk update endpoint /api/assets first
  const bulkRes = await fetch(`${baseUrl}/api/assets`, {
    method,
    headers: {
      ...getAuthHeaders(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ids: [assetId],
      dateTimeOriginal,
    }),
  });

  if (bulkRes.ok) return;

  // Fallback to single asset endpoint /api/assets/:id
  const singleRes = await fetch(`${baseUrl}/api/assets/${assetId}`, {
    method,
    headers: {
      ...getAuthHeaders(auth),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      dateTimeOriginal,
    }),
  });

  if (!singleRes.ok) {
    const errorText = await singleRes.text();
    throw new Error(`Failed to update asset timestamp (${singleRes.status}): ${errorText}`);
  }
}

export async function bulkUpdateDateTimes(
  auth: ImmichAuth,
  updates: Array<{ id: string; dateTimeOriginal: string }>
): Promise<{ success: number; failed: number; succeededIds: string[] }> {
  let success = 0;
  let failed = 0;
  const succeededIds: string[] = [];

  // If all updates share the exact same dateTimeOriginal, try a single bulk request first
  const allSameTime =
    updates.length > 1 &&
    updates.every((u) => u.dateTimeOriginal === updates[0].dateTimeOriginal);

  if (allSameTime) {
    try {
      const baseUrl = getImmichUrl(auth.baseUrl);
      const bulkRes = await fetch(`${baseUrl}/api/assets`, {
        method: await getAssetUpdateMethod(baseUrl),
        headers: {
          ...getAuthHeaders(auth),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ids: updates.map((u) => u.id),
          dateTimeOriginal: updates[0].dateTimeOriginal,
        }),
      });

      if (bulkRes.ok) {
        return { success: updates.length, failed: 0, succeededIds: updates.map((u) => u.id) };
      }
    } catch {
      // Fallback to batching below
    }
  }

  // Concurrently update with small batches
  const batchSize = 5;
  for (let i = 0; i < updates.length; i += batchSize) {
    const batch = updates.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (u) => {
        try {
          await updateAssetDateTime(auth, u.id, u.dateTimeOriginal);
          success++;
          succeededIds.push(u.id);
        } catch (err) {
          console.error(`Failed to update asset timestamp ${u.id}:`, err);
          failed++;
        }
      })
    );
  }

  return { success, failed, succeededIds };
}

