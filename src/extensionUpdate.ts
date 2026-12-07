import { fetchExtensionVersion, normalizeServerUrl } from './apiClient.js';

export const UPDATE_CHECK_CACHE_KEY = 'spacenav_ext_update_check';
export const DISMISSED_UPDATE_VERSION_KEY = 'spacenav_dismissed_ext_version';
export const UPDATE_CHECK_TTL_MS = 10 * 60 * 1000;

export interface ExtensionUpdateState {
  currentVersion: string | null;
  latestVersion: string | null;
  filename: string | null;
  available: boolean;
  hasUpdate: boolean;
  checkedAt: number;
}

interface CachedUpdateRecord {
  serverUrl: string;
  latestVersion: string | null;
  filename: string | null;
  available: boolean;
  checkedAt: number;
}

function parseSemverParts(version: string): number[] | null {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0].split('+')[0];
  if (!cleaned) return null;
  const parts = cleaned.split('.');
  if (parts.length === 0 || parts.some(p => !/^\d+$/.test(p))) return null;
  return parts.map(p => Number.parseInt(p, 10));
}

/**
 * Compare two semantic version strings.
 * Returns >0 if a > b, <0 if a < b, 0 if equal or unparseable.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(
  remoteVersion: string | null | undefined,
  currentVersion: string | null | undefined,
): boolean {
  if (!remoteVersion || !currentVersion) return false;
  return compareSemver(remoteVersion, currentVersion) > 0;
}

export function getInstalledExtensionVersion(): string | null {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getManifest === 'function') {
      const version = chrome.runtime.getManifest()?.version;
      return typeof version === 'string' && version.trim() ? version.trim() : null;
    }
  } catch {
    // Ignore outside extension context
  }
  return null;
}

export function getDismissedUpdateVersion(storage?: Pick<Storage, 'getItem'> | null): string | null {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return null;
  try {
    const val = target.getItem(DISMISSED_UPDATE_VERSION_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function dismissUpdateVersion(version: string, storage?: Pick<Storage, 'setItem'> | null): void {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target || !version.trim()) return;
  try {
    target.setItem(DISMISSED_UPDATE_VERSION_KEY, version.trim());
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function shouldShowUpdateBadge(
  state: Pick<ExtensionUpdateState, 'hasUpdate' | 'latestVersion'> | null,
  dismissedVersion: string | null,
): boolean {
  if (!state || !state.hasUpdate || !state.latestVersion) return false;
  if (!dismissedVersion) return true;
  // Re-show if an even newer version arrives than the one dismissed
  return compareSemver(state.latestVersion, dismissedVersion) > 0;
}

export function readCachedUpdateCheck(
  serverUrl: string,
  now = Date.now(),
  ttlMs = UPDATE_CHECK_TTL_MS,
  storage?: Pick<Storage, 'getItem'> | null,
): CachedUpdateRecord | null {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return null;
  try {
    const raw = target.getItem(UPDATE_CHECK_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedUpdateRecord>;
    if (
      typeof parsed.serverUrl !== 'string'
      || typeof parsed.checkedAt !== 'number'
      || parsed.serverUrl !== serverUrl
      || now - parsed.checkedAt > ttlMs
      || now < parsed.checkedAt
    ) {
      return null;
    }
    return {
      serverUrl: parsed.serverUrl,
      latestVersion: typeof parsed.latestVersion === 'string' ? parsed.latestVersion : null,
      filename: typeof parsed.filename === 'string' ? parsed.filename : null,
      available: Boolean(parsed.available),
      checkedAt: parsed.checkedAt,
    };
  } catch {
    return null;
  }
}

function writeCachedUpdateCheck(
  record: CachedUpdateRecord,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return;
  try {
    target.setItem(UPDATE_CHECK_CACHE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage errors
  }
}

export async function checkForExtensionUpdate(options: {
  serverUrl: string;
  token: string;
  currentVersion?: string | null;
  force?: boolean;
  now?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}): Promise<ExtensionUpdateState> {
  const normalizedUrl = normalizeServerUrl(options.serverUrl);
  const currentVersion = options.currentVersion !== undefined
    ? options.currentVersion
    : getInstalledExtensionVersion();
  const now = options.now ?? Date.now();

  if (!options.force) {
    const cached = readCachedUpdateCheck(normalizedUrl, now, UPDATE_CHECK_TTL_MS, options.storage);
    if (cached) {
      return {
        currentVersion,
        latestVersion: cached.latestVersion,
        filename: cached.filename,
        available: cached.available,
        hasUpdate: cached.available && isNewerVersion(cached.latestVersion, currentVersion),
        checkedAt: cached.checkedAt,
      };
    }
  }

  const remote = await fetchExtensionVersion({ serverUrl: normalizedUrl, token: options.token });
  const record: CachedUpdateRecord = {
    serverUrl: normalizedUrl,
    latestVersion: remote.version,
    filename: remote.filename,
    available: remote.available,
    checkedAt: now,
  };
  writeCachedUpdateCheck(record, options.storage);

  return {
    currentVersion,
    latestVersion: remote.version,
    filename: remote.filename,
    available: remote.available,
    hasUpdate: remote.available && isNewerVersion(remote.version, currentVersion),
    checkedAt: now,
  };
}
