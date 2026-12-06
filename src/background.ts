import type { NavData } from './data.js';
import { loadServerConnection, STORAGE_KEY } from './storage.js';
import { generateTotpCode } from './totp.js';
import {
  collectLinkedBookmarkInfo,
  matchVaultEntriesForUrl,
  normalizeCapturedUrl,
  normalizeUriRules,
  parseSafeUrl,
  type VaultEntry,
} from './vault.js';
import {
  addIgnoredVaultHost,
  loadIgnoredVaultHosts,
  loadLocalVaultCache,
  loadVaultAutoFillEnabled,
  markVaultEntryUsed,
  resolveVaultEndpoint,
  syncVaultWithServer,
  upsertVaultEntry,
} from './vaultClient.js';

type BackgroundMessage =
  | { type: 'VAULT_QUERY_URL'; url: string }
  | { type: 'VAULT_GET_TOTP'; entryId: string }
  | { type: 'VAULT_CHECK_CAPTURE'; url: string; title?: string; username: string; password: string }
  | { type: 'VAULT_SAVE_CAPTURE'; url: string; title?: string; username: string; password: string; entryId?: string }
  | { type: 'VAULT_IGNORE_HOST'; host: string }
  | { type: 'VAULT_SYNC' }
  | { type: 'VAULT_MARK_USED'; entryId: string };

async function loadLocalBookmarks() {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEY);
    const nav = res[STORAGE_KEY] as NavData | undefined;
    return Array.isArray(nav?.bookmarks) ? nav.bookmarks : [];
  } catch {
    return [];
  }
}

let lastAutoSyncAt = 0;

async function ensureFreshVault(): Promise<VaultEntry[]> {
  const now = Date.now();
  const { state, meta } = await loadLocalVaultCache();
  if (meta.dirty || now - lastAutoSyncAt > 30_000) {
    lastAutoSyncAt = now;
    const synced = await syncVaultWithServer();
    return synced.state.entries;
  }
  return state.entries;
}

async function handleMessage(message: BackgroundMessage): Promise<unknown> {
  const conn = await loadServerConnection().catch(() => null);
  const isLoggedIn = Boolean(conn && conn.serverUrl && conn.token);
  if (!isLoggedIn) {
    if (message.type === 'VAULT_QUERY_URL') {
      return { ok: true, matches: [], total: 0, mode: 'local', autoFillEnabled: false, authenticated: false };
    }
    if (message.type === 'VAULT_CHECK_CAPTURE') {
      return { ok: true, action: 'none' };
    }
    return { ok: false, error: '请先登录 SpaceNav 服务端账号' };
  }

  if (message.type === 'VAULT_SYNC') {
    lastAutoSyncAt = Date.now();
    const res = await syncVaultWithServer();
    return { ok: true, ...res };
  }

  if (message.type === 'VAULT_MARK_USED') {
    await markVaultEntryUsed(message.entryId);
    return { ok: true };
  }

  if (message.type === 'VAULT_IGNORE_HOST') {
    const ignored = await addIgnoredVaultHost(message.host);
    return { ok: true, ignored };
  }

  if (message.type === 'VAULT_GET_TOTP') {
    const { state } = await loadLocalVaultCache();
    const target = state.entries.find(e => e.id === message.entryId);
    const totp = target?.totpSecret ? generateTotpCode(target.totpSecret) : null;
    if (!totp) return { ok: false };
    return { ok: true, ...totp };
  }

  if (message.type === 'VAULT_QUERY_URL') {
    const [entries, endpoint, autoFillEnabled] = await Promise.all([
      ensureFreshVault(),
      resolveVaultEndpoint(),
      loadVaultAutoFillEnabled(),
    ]);
    const matches = matchVaultEntriesForUrl(entries, message.url);
    return {
      ok: true,
      matches: matches.map(m => ({
        entry: {
          ...m.entry,
          hasTotp: Boolean(m.entry.totpSecret),
        },
        score: m.score,
        matchedUri: m.matchedUri,
      })),
      total: entries.length,
      mode: endpoint.mode,
      username: endpoint.username,
      autoFillEnabled,
    };
  }

  if (message.type === 'VAULT_CHECK_CAPTURE') {
    const parsed = parseSafeUrl(message.url);
    if (!parsed || !message.password) {
      return { ok: true, action: 'none' };
    }
    const ignored = await loadIgnoredVaultHosts();
    if (ignored.includes(parsed.host.toLowerCase())) {
      return { ok: true, action: 'none' };
    }

    const entries = await ensureFreshVault();
    const matches = matchVaultEntriesForUrl(entries, message.url);
    const cleanUser = message.username.trim();
    const sameUserMatch = matches.find(m => m.entry.username.toLowerCase() === cleanUser.toLowerCase());

    if (sameUserMatch && sameUserMatch.entry.password === message.password) {
      await markVaultEntryUsed(sameUserMatch.entry.id);
      return { ok: true, action: 'none' };
    }

    if (matches.length > 0) {
      return {
        ok: true,
        action: 'choice',
        entryId: sameUserMatch?.entry.id ?? matches[0].entry.id,
        isSameUser: Boolean(sameUserMatch),
        title: sameUserMatch?.entry.title || matches[0].entry.title || message.title?.trim() || parsed.hostname,
        host: parsed.host,
        existingEntries: matches.map(m => ({
          id: m.entry.id,
          title: m.entry.title,
          username: m.entry.username,
        })),
      };
    }

    return {
      ok: true,
      action: 'create',
      title: message.title?.trim() || parsed.hostname,
      host: parsed.host,
    };
  }

  if (message.type === 'VAULT_SAVE_CAPTURE') {
    const capturedRule = normalizeCapturedUrl(message.url);
    const bookmarks = await loadLocalBookmarks();
    const linked = collectLinkedBookmarkInfo(message.url, bookmarks);
    const { state } = await loadLocalVaultCache();
    const existing = message.entryId ? state.entries.find(e => e.id === message.entryId) : undefined;

    const mergedUrls = normalizeUriRules([
      ...(existing?.urls ?? []),
      ...(capturedRule ? [capturedRule] : []),
      ...linked.extraRules,
    ]);

    const parsed = parseSafeUrl(message.url);
    const title =
      existing?.title
      || linked.bookmarkName
      || message.title?.trim()
      || parsed?.hostname
      || '网站凭证';

    const saved = await upsertVaultEntry({
      id: existing?.id,
      title,
      urls: mergedUrls,
      username: message.username.trim(),
      password: message.password,
      notes: existing?.notes,
      bookmarkId: existing?.bookmarkId ?? linked.bookmarkId,
      lastUsedAt: Date.now(),
    });

    return {
      ok: true,
      entry: saved.entry,
      conflictArchived: saved.conflictArchived,
      synced: !saved.meta.dirty,
    };
  }

  return { ok: false, error: 'Unknown message type' };
}

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== 'object' || typeof (rawMessage as { type?: unknown }).type !== 'string') {
    return false;
  }
  const msg = rawMessage as BackgroundMessage;
  if (!msg.type.startsWith('VAULT_')) return false;

  handleMessage(msg)
    .then(result => sendResponse(result))
    .catch(err => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true;
});
