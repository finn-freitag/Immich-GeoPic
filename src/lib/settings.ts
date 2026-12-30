import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { BaseMap, BaseMapPreset, DEFAULT_BASEMAP, BASEMAP_PRESETS } from "@/types/BaseMap";

import { AppSettings, DEFAULT_APP_SETTINGS } from "@/types/AppSettings";
import { withFileLock } from "./fileLock";

export { DEFAULT_BASEMAP, BASEMAP_PRESETS };

interface UserSettingEntry {
  selectedBaseMapId?: string;
  appSettings?: Partial<AppSettings>;
}

interface SettingsData {
  baseMaps: BaseMap[];
  userSettings: Record<string, UserSettingEntry>;
  defaultSelectedBaseMapId: string;
  defaultAppSettings?: Partial<AppSettings>;
}

export function getDataDir(): string {
  return process.env.GEOPIC_DATA_DIR || path.join(process.cwd(), "data");
}

function getSettingsFilePath(): string {
  return path.join(getDataDir(), "settings.json");
}

async function readSettings(): Promise<SettingsData> {
  const filePath = getSettingsFilePath();
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as SettingsData;

    // Validate structure
    const baseMaps = Array.isArray(parsed.baseMaps) ? parsed.baseMaps : [];
    // Ensure default OSM is present at the beginning
    const hasDefault = baseMaps.some((b) => b.id === DEFAULT_BASEMAP.id);
    if (!hasDefault) {
      baseMaps.unshift(DEFAULT_BASEMAP);
    }

    return {
      baseMaps,
      userSettings: parsed.userSettings && typeof parsed.userSettings === "object" ? parsed.userSettings : {},
      defaultSelectedBaseMapId: parsed.defaultSelectedBaseMapId || DEFAULT_BASEMAP.id,
      defaultAppSettings: parsed.defaultAppSettings && typeof parsed.defaultAppSettings === "object" ? parsed.defaultAppSettings : {},
    };
  } catch {
    // If file doesn't exist or is invalid, return default state
    return {
      baseMaps: [DEFAULT_BASEMAP],
      userSettings: {},
      defaultSelectedBaseMapId: DEFAULT_BASEMAP.id,
      defaultAppSettings: {},
    };
  }
}

async function writeSettings(data: SettingsData): Promise<void> {
  const dir = getDataDir();
  const filePath = getSettingsFilePath();
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;

  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(tempPath, JSON.stringify(data, null, 2), "utf-8");
    await fs.rename(tempPath, filePath);
  } catch (err: unknown) {
    try {
      await fs.unlink(tempPath);
    } catch {
      // ignore
    }

    if (err && typeof err === "object" && "code" in err && err.code === "EACCES") {
      console.error(
        `[GeoPic Settings] Permission denied writing to data directory "${dir}". ` +
        `Use a Docker named volume (e.g. "geopic-data:/app/data") or ensure the host mount is writable by UID ${process.getuid?.() ?? "unknown"} (see PUID/PGID in the README).`
      );
      throw new Error(
        `Permission denied writing to "${dir}". Please ensure the volume is writable (e.g. use a Docker named volume "geopic-data:/app/data" in docker-compose.yml).`
      );
    }

    throw err;
  }
}

export async function getUserBaseMaps(userId?: string): Promise<{
  selectedId: string;
  baseMaps: BaseMap[];
  presets: BaseMapPreset[];
}> {
  const settings = await readSettings();
  const userKey = userId || "default";
  let selectedId = settings.userSettings[userKey]?.selectedBaseMapId || settings.defaultSelectedBaseMapId;

  // Fallback if selectedId does not exist in baseMaps
  const exists = settings.baseMaps.some((b) => b.id === selectedId);
  if (!exists) {
    selectedId = DEFAULT_BASEMAP.id;
  }

  return {
    selectedId,
    baseMaps: settings.baseMaps,
    presets: BASEMAP_PRESETS,
  };
}

async function setUserSelectedBaseMapUnlocked(userId: string | undefined, selectedId: string): Promise<void> {
  const settings = await readSettings();
  const userKey = userId || "default";

  // Ensure selectedId exists
  const exists = settings.baseMaps.some((b) => b.id === selectedId);
  if (!exists) {
    throw new Error(`Base-map with id "${selectedId}" not found`);
  }

  if (!settings.userSettings[userKey]) {
    settings.userSettings[userKey] = { selectedBaseMapId: selectedId };
  } else {
    settings.userSettings[userKey].selectedBaseMapId = selectedId;
  }

  if (!userId || userKey === "default") {
    settings.defaultSelectedBaseMapId = selectedId;
  }

  await writeSettings(settings);
}

async function addCustomBaseMapUnlocked(
  baseMap: Omit<BaseMap, "id" | "isDefault" | "ownerId">,
  userId?: string
): Promise<{ selectedId: string; baseMaps: BaseMap[]; presets: BaseMapPreset[] }> {
  const trimmedName = (baseMap.name || "").trim();
  const trimmedUrl = (baseMap.url || "").trim();

  if (!trimmedName) {
    throw new Error("Base map name is required");
  }
  if (!trimmedUrl) {
    throw new Error("Base map URL is required");
  }

  // URL must contain {z}, {x}, and {y}
  if (!trimmedUrl.includes("{z}") || !trimmedUrl.includes("{x}") || !trimmedUrl.includes("{y}")) {
    throw new Error("Base map URL must contain tile coordinate placeholders: {z}, {x}, and {y}");
  }

  const settings = await readSettings();
  const id = `custom_${crypto.randomUUID().slice(0, 8)}`;

  const newBaseMap: BaseMap = {
    id,
    name: trimmedName,
    url: trimmedUrl,
    attribution: (baseMap.attribution || "").trim(),
    maxZoom: typeof baseMap.maxZoom === "number" && baseMap.maxZoom > 0 ? baseMap.maxZoom : 19,
    subdomains: (baseMap.subdomains || "abc").trim(),
    isDefault: false,
    ownerId: userId || "default",
  };

  settings.baseMaps.push(newBaseMap);

  // Set the newly created base map as the selected one for this user
  const userKey = userId || "default";
  if (!settings.userSettings[userKey]) {
    settings.userSettings[userKey] = { selectedBaseMapId: id };
  } else {
    settings.userSettings[userKey].selectedBaseMapId = id;
  }

  await writeSettings(settings);

  return {
    selectedId: id,
    baseMaps: settings.baseMaps,
    presets: BASEMAP_PRESETS,
  };
}

async function deleteCustomBaseMapUnlocked(
  id: string,
  userId?: string
): Promise<{ selectedId: string; baseMaps: BaseMap[]; presets: BaseMapPreset[] }> {
  if (id === DEFAULT_BASEMAP.id) {
    throw new Error("Cannot delete default OpenStreetMap base-map");
  }

  const settings = await readSettings();
  const target = settings.baseMaps.find((b) => b.id === id);
  if (!target) {
    throw new Error(`Base map with id "${id}" not found`);
  }

  // Base maps are shared between all users; only the user who added one may delete it.
  // Legacy entries without ownerId remain deletable by anyone.
  const userKey = userId || "default";
  if (target.ownerId && target.ownerId !== userKey) {
    throw new Error("Only the user who added this base map can delete it");
  }

  settings.baseMaps = settings.baseMaps.filter((b) => b.id !== id);

  // If deleted base map was selected by any user, fallback to DEFAULT_BASEMAP.id
  for (const userKey of Object.keys(settings.userSettings)) {
    if (settings.userSettings[userKey].selectedBaseMapId === id) {
      settings.userSettings[userKey].selectedBaseMapId = DEFAULT_BASEMAP.id;
    }
  }

  if (settings.defaultSelectedBaseMapId === id) {
    settings.defaultSelectedBaseMapId = DEFAULT_BASEMAP.id;
  }

  await writeSettings(settings);

  return getUserBaseMaps(userId);
}

const TIMESPAN_PRESETS = ["1m", "3m", "6m", "1y", "all"] as const;

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps only known AppSettings keys with values of the correct type.
 * Unknown keys and invalid values are dropped.
 */
export function sanitizeAppSettings(input: unknown): Partial<AppSettings> {
  const out: Partial<AppSettings> = {};
  if (!input || typeof input !== "object") return out;
  const src = input as Record<string, unknown>;

  for (const key of ["autoDetectDstMismatch", "preferGpxTimezone", "strictGpxUtc", "showContinuousPolyline", "confirmBulkLocationUpdates"] as const) {
    if (typeof src[key] === "boolean") out[key] = src[key] as boolean;
  }
  if (typeof src.fallbackTimezone === "string" && src.fallbackTimezone.trim() && isValidTimeZone(src.fallbackTimezone.trim())) {
    out.fallbackTimezone = src.fallbackTimezone.trim();
  }
  if (typeof src.polylineColor === "string" && /^#[0-9a-fA-F]{3,8}$/.test(src.polylineColor.trim())) {
    out.polylineColor = src.polylineColor.trim();
  }
  if (typeof src.markerTooltipThreshold === "number" && Number.isFinite(src.markerTooltipThreshold) && src.markerTooltipThreshold >= 0) {
    out.markerTooltipThreshold = Math.round(src.markerTooltipThreshold);
  }
  if (typeof src.defaultTimespanPreset === "string" && (TIMESPAN_PRESETS as readonly string[]).includes(src.defaultTimespanPreset)) {
    out.defaultTimespanPreset = src.defaultTimespanPreset as AppSettings["defaultTimespanPreset"];
  }
  return out;
}

export async function getAppSettings(userId?: string): Promise<AppSettings> {
  const settings = await readSettings();
  const userKey = userId || "default";
  const userApp = settings.userSettings[userKey]?.appSettings || {};
  const defaultApp = settings.defaultAppSettings || {};

  return {
    ...DEFAULT_APP_SETTINGS,
    ...defaultApp,
    ...userApp,
  };
}

async function updateAppSettingsUnlocked(
  userId: string | undefined,
  partialSettings: Partial<AppSettings>
): Promise<AppSettings> {
  const settings = await readSettings();
  const userKey = userId || "default";

  if (!settings.userSettings[userKey]) {
    settings.userSettings[userKey] = {};
  }

  partialSettings = sanitizeAppSettings(partialSettings);
  const current = settings.userSettings[userKey].appSettings || {};
  const updated = {
    ...current,
    ...partialSettings,
  };

  settings.userSettings[userKey].appSettings = updated;

  if (!userId || userKey === "default") {
    settings.defaultAppSettings = {
      ...(settings.defaultAppSettings || {}),
      ...partialSettings,
    };
  }

  await writeSettings(settings);

  return getAppSettings(userId);
}


export async function setUserSelectedBaseMap(userId: string | undefined, selectedId: string): Promise<void> {
  return withFileLock(getSettingsFilePath(), () => setUserSelectedBaseMapUnlocked(userId, selectedId));
}

export async function addCustomBaseMap(baseMap: Omit<BaseMap, "id" | "isDefault" | "ownerId">, userId?: string): Promise<{ selectedId: string; baseMaps: BaseMap[]; presets: BaseMapPreset[] }> {
  return withFileLock(getSettingsFilePath(), () => addCustomBaseMapUnlocked(baseMap, userId));
}

export async function deleteCustomBaseMap(id: string, userId?: string): Promise<{ selectedId: string; baseMaps: BaseMap[]; presets: BaseMapPreset[] }> {
  return withFileLock(getSettingsFilePath(), () => deleteCustomBaseMapUnlocked(id, userId));
}

export async function updateAppSettings(userId: string | undefined, partialSettings: Partial<AppSettings>): Promise<AppSettings> {
  return withFileLock(getSettingsFilePath(), () => updateAppSettingsUnlocked(userId, partialSettings));
}
