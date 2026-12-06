import { getActiveRemoteConnection, isServerMode, normalizeServerUrl } from './apiClient.js';
import { isExtension, SERVER_CONNECTION_KEY } from './storage.js';
import {
  archivePasswordItem,
  createEmptyVaultState,
  createVaultId,
  mergeVaultStates,
  sanitizeVaultEntry,
  sanitizeVaultState,
  type VaultEntry,
  type VaultState,
  type VaultTombstone,
} from './vault.js';

export const VAULT_CACHE_KEY = 'spaceNavVaultCache';
export const VAULT_META_KEY = 'spaceNavVaultMeta';
export const VAULT_IGNORED_HOSTS_KEY = 'spaceNavVaultIgnoredHosts';
export const VAULT_AUTOFILL_ENABLED_KEY = 'spaceNavVaultAutoFillEnabled';

export interface VaultSyncMeta {
  etag: string | null;
  dirty: boolean;
  lastSyncedAt: number | null;
  lastError?: string | null;
}

export interface VaultConnectionEndpoint {
  mode: 'server-web' | 'server-remote' | 'local';
  baseUrl: string;
  token?: string;
  username?: string;
}

export interface VaultSyncResponse {
  state: VaultState;
  meta: VaultSyncMeta;
  conflicts: string[];
  mode: VaultConnectionEndpoint['mode'];
  username?: string;
}

async function readStoreValue<T>(key: string): Promise<T | null> {
  if (isExtension()) {
    try {
      const res = await chrome.storage.local.get(key);
      return (res[key] as T) ?? null;
    } catch {
      return null;
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function writeStoreValue(key: string, value: unknown): Promise<void> {
  if (isExtension()) {
    try {
      await chrome.storage.local.set({ [key]: value });
    } catch {}
    return;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }
}

export async function resolveVaultEndpoint(): Promise<VaultConnectionEndpoint> {
  if (isServerMode()) {
    return { mode: 'server-web', baseUrl: '' };
  }
  const active = getActiveRemoteConnection();
  if (active?.serverUrl && active?.token) {
    return {
      mode: 'server-remote',
      baseUrl: normalizeServerUrl(active.serverUrl),
      token: active.token,
      username: active.username,
    };
  }
  const stored = await readStoreValue<{ serverUrl?: string; token?: string; username?: string }>(SERVER_CONNECTION_KEY);
  if (stored?.serverUrl && stored?.token) {
    try {
      return {
        mode: 'server-remote',
        baseUrl: normalizeServerUrl(stored.serverUrl),
        token: stored.token,
        username: stored.username,
      };
    } catch {
      // Invalid URL stored
    }
  }
  return { mode: 'local', baseUrl: '' };
}

export async function loadLocalVaultCache(): Promise<{ state: VaultState; meta: VaultSyncMeta }> {
  const [rawState, rawMeta] = await Promise.all([
    readStoreValue<VaultState>(VAULT_CACHE_KEY),
    readStoreValue<VaultSyncMeta>(VAULT_META_KEY),
  ]);
  return {
    state: rawState ? sanitizeVaultState(rawState) : createEmptyVaultState(0),
    meta: {
      etag: rawMeta?.etag ?? null,
      dirty: Boolean(rawMeta?.dirty),
      lastSyncedAt: typeof rawMeta?.lastSyncedAt === 'number' ? rawMeta.lastSyncedAt : null,
      lastError: rawMeta?.lastError ?? null,
    },
  };
}

export async function saveLocalVaultCache(state: VaultState, meta: VaultSyncMeta): Promise<void> {
  await Promise.all([
    writeStoreValue(VAULT_CACHE_KEY, state),
    writeStoreValue(VAULT_META_KEY, meta),
  ]);
}

export async function loadIgnoredVaultHosts(): Promise<string[]> {
  const list = await readStoreValue<string[]>(VAULT_IGNORED_HOSTS_KEY);
  return Array.isArray(list) ? list.filter(item => typeof item === 'string' && item.trim()) : [];
}

export async function addIgnoredVaultHost(host: string): Promise<string[]> {
  const clean = host.trim().toLowerCase();
  const prev = await loadIgnoredVaultHosts();
  if (!clean || prev.includes(clean)) return prev;
  const next = [...prev, clean];
  await writeStoreValue(VAULT_IGNORED_HOSTS_KEY, next);
  return next;
}

export async function removeIgnoredVaultHost(host: string): Promise<string[]> {
  const clean = host.trim().toLowerCase();
  const prev = await loadIgnoredVaultHosts();
  const next = prev.filter(item => item.toLowerCase() !== clean);
  await writeStoreValue(VAULT_IGNORED_HOSTS_KEY, next);
  return next;
}

export async function clearIgnoredVaultHosts(): Promise<string[]> {
  await writeStoreValue(VAULT_IGNORED_HOSTS_KEY, []);
  return [];
}

export async function loadVaultAutoFillEnabled(): Promise<boolean> {
  const val = await readStoreValue<boolean>(VAULT_AUTOFILL_ENABLED_KEY);
  return val !== false; // Enabled by default
}

export async function saveVaultAutoFillEnabled(enabled: boolean): Promise<void> {
  await writeStoreValue(VAULT_AUTOFILL_ENABLED_KEY, Boolean(enabled));
}

function buildVaultFetchInit(endpoint: VaultConnectionEndpoint, method: string, body?: unknown, extraHeaders?: Record<string, string>): RequestInit {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (endpoint.token) {
    headers.Authorization = `Bearer ${endpoint.token}`;
  }
  return {
    method,
    credentials: endpoint.mode === 'server-web' ? 'same-origin' : 'omit',
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  };
}

function buildEndpointUrl(endpoint: VaultConnectionEndpoint, route: string): string {
  return endpoint.baseUrl ? `${endpoint.baseUrl}${route}` : route;
}

export async function syncVaultWithServer(): Promise<VaultSyncResponse> {
  const endpoint = await resolveVaultEndpoint();
  const { state: localState, meta: localMeta } = await loadLocalVaultCache();

  if (endpoint.mode === 'local') {
    return {
      state: localState,
      meta: localMeta,
      conflicts: [],
      mode: 'local',
    };
  }

  try {
    // If local has pending dirty changes, use POST /api/vault/sync to merge atomically on server
    if (localMeta.dirty) {
      const res = await fetch(
        buildEndpointUrl(endpoint, '/api/vault/sync'),
        buildVaultFetchInit(endpoint, 'POST', localState),
      );
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `密码库同步失败 (${res.status})`);
      }
      const json = (await res.json()) as {
        entries: VaultEntry[];
        tombstones: VaultTombstone[];
        conflicts?: string[];
        updatedAt: number;
        etag?: string;
      };
      const merged = sanitizeVaultState({
        version: 1,
        entries: json.entries,
        tombstones: json.tombstones,
        updatedAt: json.updatedAt,
      });
      const nextMeta: VaultSyncMeta = {
        etag: json.etag ?? res.headers.get('etag') ?? localMeta.etag,
        dirty: false,
        lastSyncedAt: Date.now(),
        lastError: null,
      };
      await saveLocalVaultCache(merged, nextMeta);
      return {
        state: merged,
        meta: nextMeta,
        conflicts: json.conflicts ?? [],
        mode: endpoint.mode,
        username: endpoint.username,
      };
    }

    // Otherwise do a fast conditional GET with If-None-Match
    const headers: Record<string, string> = {};
    if (localMeta.etag) headers['If-None-Match'] = localMeta.etag;
    const res = await fetch(
      buildEndpointUrl(endpoint, '/api/vault/entries'),
      buildVaultFetchInit(endpoint, 'GET', undefined, headers),
    );
    if (res.status === 304) {
      const nextMeta: VaultSyncMeta = {
        ...localMeta,
        lastSyncedAt: Date.now(),
        lastError: null,
      };
      await saveLocalVaultCache(localState, nextMeta);
      return {
        state: localState,
        meta: nextMeta,
        conflicts: [],
        mode: endpoint.mode,
        username: endpoint.username,
      };
    }
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `拉取密码库失败 (${res.status})`);
    }
    const json = (await res.json()) as {
      entries: VaultEntry[];
      tombstones: VaultTombstone[];
      updatedAt: number;
      etag?: string;
    };
    const remoteState = sanitizeVaultState({
      version: 1,
      entries: json.entries,
      tombstones: json.tombstones,
      updatedAt: json.updatedAt,
    });
    const nextMeta: VaultSyncMeta = {
      etag: json.etag ?? res.headers.get('etag') ?? localMeta.etag,
      dirty: false,
      lastSyncedAt: Date.now(),
      lastError: null,
    };
    await saveLocalVaultCache(remoteState, nextMeta);
    return {
      state: remoteState,
      meta: nextMeta,
      conflicts: [],
      mode: endpoint.mode,
      username: endpoint.username,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errMeta: VaultSyncMeta = { ...localMeta, lastError: message };
    await saveLocalVaultCache(localState, errMeta);
    return {
      state: localState,
      meta: errMeta,
      conflicts: [],
      mode: endpoint.mode,
      username: endpoint.username,
    };
  }
}

export async function upsertVaultEntry(
  draft: Omit<VaultEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: number; updatedAt?: number },
): Promise<{ entry: VaultEntry; state: VaultState; meta: VaultSyncMeta; conflictArchived: boolean }> {
  const now = Date.now();
  const { state: localState, meta: localMeta } = await loadLocalVaultCache();
  const existing = draft.id ? localState.entries.find(e => e.id === draft.id) : undefined;
  const baseUpdatedAt = existing?.updatedAt;

  let history = existing?.passwordHistory ?? [];
  if (existing && existing.password && existing.password !== draft.password) {
    history = archivePasswordItem(history, {
      username: existing.username,
      password: existing.password,
      archivedAt: now,
      reason: 'update',
    });
  }

  const clean = sanitizeVaultEntry(
    {
      ...draft,
      id: existing?.id ?? draft.id ?? createVaultId(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: Math.max(now, (existing?.updatedAt ?? 0) + 1),
      ...(history.length ? { passwordHistory: history } : {}),
    },
    now,
  );
  if (!clean) throw new Error('凭证信息不完整。');

  const nextEntries = existing
    ? localState.entries.map(e => (e.id === clean.id ? clean : e))
    : [clean, ...localState.entries];
  const nextState: VaultState = {
    version: 1,
    entries: nextEntries,
    tombstones: localState.tombstones.filter(t => t.id !== clean.id),
    updatedAt: Math.max(now, localState.updatedAt + 1),
  };

  const dirtyMeta: VaultSyncMeta = { ...localMeta, dirty: true, lastError: null };
  await saveLocalVaultCache(nextState, dirtyMeta);

  const endpoint = await resolveVaultEndpoint();
  if (endpoint.mode === 'local') {
    return { entry: clean, state: nextState, meta: dirtyMeta, conflictArchived: false };
  }

  try {
    const route = existing
      ? `/api/vault/entries/${encodeURIComponent(clean.id)}`
      : '/api/vault/entries';
    const method = existing ? 'PUT' : 'POST';
    const res = await fetch(
      buildEndpointUrl(endpoint, route),
      buildVaultFetchInit(endpoint, method, { entry: clean, baseUpdatedAt }),
    );
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `保存凭证失败 (${res.status})`);
    }
    const json = (await res.json()) as {
      entry: VaultEntry;
      conflictArchived?: boolean;
      etag?: string;
      updatedAt?: number;
    };
    const serverEntry = sanitizeVaultEntry(json.entry, now) ?? clean;
    const syncedState: VaultState = {
      ...nextState,
      entries: nextState.entries.map(e => (e.id === serverEntry.id ? serverEntry : e)),
      updatedAt: Math.max(nextState.updatedAt, json.updatedAt ?? now),
    };
    const syncedMeta: VaultSyncMeta = {
      etag: json.etag ?? res.headers.get('etag') ?? localMeta.etag,
      dirty: false,
      lastSyncedAt: Date.now(),
      lastError: null,
    };
    await saveLocalVaultCache(syncedState, syncedMeta);
    return {
      entry: serverEntry,
      state: syncedState,
      meta: syncedMeta,
      conflictArchived: Boolean(json.conflictArchived),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const offlineMeta: VaultSyncMeta = { ...dirtyMeta, lastError: message };
    await saveLocalVaultCache(nextState, offlineMeta);
    return { entry: clean, state: nextState, meta: offlineMeta, conflictArchived: false };
  }
}

export async function deleteVaultEntry(
  entryId: string,
): Promise<{ state: VaultState; meta: VaultSyncMeta }> {
  const now = Date.now();
  const { state: localState, meta: localMeta } = await loadLocalVaultCache();
  const tombstone: VaultTombstone = { id: entryId, deletedAt: now };
  const nextState: VaultState = {
    version: 1,
    entries: localState.entries.filter(e => e.id !== entryId),
    tombstones: [tombstone, ...localState.tombstones.filter(t => t.id !== entryId)],
    updatedAt: Math.max(now, localState.updatedAt + 1),
  };
  const dirtyMeta: VaultSyncMeta = { ...localMeta, dirty: true, lastError: null };
  await saveLocalVaultCache(nextState, dirtyMeta);

  const endpoint = await resolveVaultEndpoint();
  if (endpoint.mode === 'local') {
    return { state: nextState, meta: dirtyMeta };
  }

  try {
    const res = await fetch(
      buildEndpointUrl(endpoint, `/api/vault/entries/${encodeURIComponent(entryId)}`),
      buildVaultFetchInit(endpoint, 'DELETE'),
    );
    if (!res.ok) {
      throw new Error(`删除凭证失败 (${res.status})`);
    }
    const json = (await res.json()) as { etag?: string; updatedAt?: number };
    const syncedMeta: VaultSyncMeta = {
      etag: json.etag ?? res.headers.get('etag') ?? localMeta.etag,
      dirty: false,
      lastSyncedAt: Date.now(),
      lastError: null,
    };
    await saveLocalVaultCache(nextState, syncedMeta);
    return { state: nextState, meta: syncedMeta };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const offlineMeta: VaultSyncMeta = { ...dirtyMeta, lastError: message };
    await saveLocalVaultCache(nextState, offlineMeta);
    return { state: nextState, meta: offlineMeta };
  }
}

export async function markVaultEntryUsed(entryId: string): Promise<void> {
  const { state, meta } = await loadLocalVaultCache();
  const target = state.entries.find(e => e.id === entryId);
  if (!target) return;
  const now = Date.now();
  const nextState: VaultState = {
    ...state,
    entries: state.entries.map(e => (e.id === entryId ? { ...e, lastUsedAt: now } : e)),
  };
  await saveLocalVaultCache(nextState, meta);
}

export async function batchImportVaultEntries(imported: VaultEntry[]): Promise<VaultSyncResponse> {
  if (imported.length === 0) return syncVaultWithServer();
  const now = Date.now();
  const { state: localState, meta: localMeta } = await loadLocalVaultCache();

  // Deduplicate against existing entries by (primary uri + username)
  const existingKeys = new Set(
    localState.entries.map(e => `${(e.urls[0]?.uri ?? '').toLowerCase()}|${e.username.toLowerCase()}`),
  );
  const freshEntries = imported.filter(item => {
    const key = `${(item.urls[0]?.uri ?? '').toLowerCase()}|${item.username.toLowerCase()}`;
    if (existingKeys.has(key)) return false;
    existingKeys.add(key);
    return true;
  });

  const merged = mergeVaultStates(
    localState,
    { version: 1, entries: freshEntries, tombstones: [], updatedAt: now },
    now,
  ).state;

  const dirtyMeta: VaultSyncMeta = { ...localMeta, dirty: true, lastError: null };
  await saveLocalVaultCache(merged, dirtyMeta);
  return syncVaultWithServer();
}
