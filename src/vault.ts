import type { Bookmark } from './data.js';

export type VaultMatchMode = 'default' | 'host' | 'domain' | 'startsWith' | 'exact';

export interface VaultUriRule {
  uri: string;
  match?: VaultMatchMode;
}

export interface VaultPasswordHistoryItem {
  username: string;
  password: string;
  archivedAt: number;
  reason: 'update' | 'conflict';
}

export interface VaultEntry {
  id: string;
  title: string;
  urls: VaultUriRule[];
  username: string;
  password: string;
  totpSecret?: string;
  notes?: string;
  bookmarkId?: string;
  passwordHistory?: VaultPasswordHistoryItem[];
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

export interface VaultTombstone {
  id: string;
  deletedAt: number;
}

export interface VaultState {
  version: 1;
  entries: VaultEntry[];
  tombstones: VaultTombstone[];
  updatedAt: number;
}

export interface VaultMatchResult {
  entry: VaultEntry;
  score: number;
  matchedUri: string;
}

export const VAULT_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_PASSWORD_HISTORY = 10;

const PUBLIC_HOSTING_SUFFIXES = new Set([
  'github.io',
  'gitlab.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'herokuapp.com',
  'fly.dev',
  'onrender.com',
  'railway.app',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'cloudfront.net',
  'amazonaws.com',
  'azurewebsites.net',
]);

const TWO_PART_PUBLIC_TLDS = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'com.hk',
  'com.tw',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.au',
  'com.sg',
  'com.br',
]);

export function createEmptyVaultState(now = Date.now()): VaultState {
  return {
    version: 1,
    entries: [],
    tombstones: [],
    updatedAt: now,
  };
}

export function createVaultId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `v_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function parseSafeUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

export function isLocalOrIpHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':')) return true; // IPv6
  if (!h.includes('.')) return true; // Single-label intranet host (e.g. http://nas:5000)
  return false;
}

export function getRegistrableDomain(hostname: string): string {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (isLocalOrIpHostname(h)) return h;
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return h;
  const lastTwo = parts.slice(-2).join('.');
  if (PUBLIC_HOSTING_SUFFIXES.has(lastTwo) || TWO_PART_PUBLIC_TLDS.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/** Normalize a captured page URL for storage (strictly isolates full subdomain + port by default). */
export function normalizeCapturedUrl(rawUrl: string): VaultUriRule | null {
  const parsed = parseSafeUrl(rawUrl);
  if (!parsed) return null;
  return { uri: parsed.origin, match: 'host' };
}

export function normalizeUriRules(rawUrls: unknown): VaultUriRule[] {
  if (!Array.isArray(rawUrls)) return [];
  const seen = new Set<string>();
  const out: VaultUriRule[] = [];
  for (const item of rawUrls) {
    let uri = '';
    let match: VaultMatchMode | undefined;
    if (typeof item === 'string') {
      uri = item.trim();
    } else if (item && typeof item === 'object') {
      const rec = item as { uri?: unknown; match?: unknown };
      if (typeof rec.uri === 'string') uri = rec.uri.trim();
      if (
        rec.match === 'default'
        || rec.match === 'host'
        || rec.match === 'domain'
        || rec.match === 'startsWith'
        || rec.match === 'exact'
      ) {
        match = rec.match;
      }
    }
    if (!uri) continue;
    const parsed = parseSafeUrl(uri);
    const canonicalUri = parsed ? (match === 'exact' || match === 'startsWith' ? parsed.href : parsed.origin) : uri;
    const effectiveMatch: VaultMatchMode = match ?? 'host';
    const key = `${effectiveMatch}|${canonicalUri.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ uri: canonicalUri, match: effectiveMatch });
  }
  return out;
}

/**
 * Evaluate how well a single VaultUriRule matches a target page URL.
 * Returns 0 if no match (or blocked by HTTPS->HTTP downgrade protection),
 * higher score = more specific match.
 *
 * By default ('default' and 'host'), strictly isolates full subdomain + port (`url.host`).
 * Use explicit 'domain' mode for cross-subdomain eTLD+1 matching.
 */
export function scoreUriRuleMatch(rule: VaultUriRule, targetUrl: URL): number {
  const ruleUrl = parseSafeUrl(rule.uri);
  if (!ruleUrl) return 0;

  // Never auto-match an HTTPS credential onto an insecure HTTP page.
  if (ruleUrl.protocol === 'https:' && targetUrl.protocol === 'http:') {
    return 0;
  }

  const mode: VaultMatchMode = rule.match ?? 'host';

  if (mode === 'exact') {
    const a = `${ruleUrl.origin}${ruleUrl.pathname}${ruleUrl.search}`;
    const b = `${targetUrl.origin}${targetUrl.pathname}${targetUrl.search}`;
    return a === b ? 100 : 0;
  }

  if (mode === 'startsWith') {
    const prefix = `${ruleUrl.origin}${ruleUrl.pathname}`.replace(/\/+$/, '');
    const candidate = `${targetUrl.origin}${targetUrl.pathname}`;
    if (candidate === prefix || candidate.startsWith(`${prefix}/`)) {
      return 90;
    }
    return 0;
  }

  if (mode === 'domain' && !isLocalOrIpHostname(ruleUrl.hostname) && !isLocalOrIpHostname(targetUrl.hostname)) {
    // Explicit cross-subdomain matching: exact origin > exact hostname > registrable domain (eTLD+1)
    if (ruleUrl.origin.toLowerCase() === targetUrl.origin.toLowerCase()) return 80;
    if (ruleUrl.hostname.toLowerCase() === targetUrl.hostname.toLowerCase()) return 70;
    const ruleDomain = getRegistrableDomain(ruleUrl.hostname);
    const targetDomain = getRegistrableDomain(targetUrl.hostname);
    return ruleDomain && ruleDomain === targetDomain ? 50 : 0;
  }

  // Default & 'host': strict full subdomain + port match (`host` includes port when non-default)
  if (ruleUrl.host.toLowerCase() !== targetUrl.host.toLowerCase()) return 0;
  return ruleUrl.origin.toLowerCase() === targetUrl.origin.toLowerCase() ? 85 : 80;
}

export function matchVaultEntriesForUrl(entries: VaultEntry[], rawUrl: string): VaultMatchResult[] {
  const targetUrl = parseSafeUrl(rawUrl);
  if (!targetUrl) return [];

  const matches: VaultMatchResult[] = [];
  for (const entry of entries) {
    let bestScore = 0;
    let bestUri = '';
    for (const rule of entry.urls) {
      const score = scoreUriRuleMatch(rule, targetUrl);
      if (score > bestScore) {
        bestScore = score;
        bestUri = rule.uri;
      }
    }
    if (bestScore > 0) {
      matches.push({ entry, score: bestScore, matchedUri: bestUri });
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aUsed = a.entry.lastUsedAt ?? 0;
    const bUsed = b.entry.lastUsedAt ?? 0;
    if (bUsed !== aUsed) return bUsed - aUsed;
    return b.entry.updatedAt - a.entry.updatedAt;
  });

  return matches;
}

/**
 * Given a captured page URL and the user's SpaceNav bookmarks, find if any bookmark matches
 * (by internalUrl or externalUrl). If so, return BOTH internalUrl and externalUrl as VaultUriRules
 * plus the bookmark id & name so LAN + WAN credentials automatically stay paired!
 */
export function collectLinkedBookmarkInfo(
  rawUrl: string,
  bookmarks: Bookmark[],
): { bookmarkId?: string; bookmarkName?: string; extraRules: VaultUriRule[] } {
  const target = parseSafeUrl(rawUrl);
  if (!target) return { extraRules: [] };

  for (const bm of bookmarks) {
    const urls = [bm.internalUrl, bm.externalUrl].filter((u): u is string => Boolean(u && u.trim()));
    if (urls.length === 0) continue;

    const rules = normalizeUriRules(urls);
    const hits = rules.some(rule => scoreUriRuleMatch(rule, target) >= 70);
    if (hits) {
      return {
        bookmarkId: bm.id,
        bookmarkName: bm.name,
        extraRules: rules,
      };
    }
  }
  return { extraRules: [] };
}

export function matchVaultEntriesForBookmark(entries: VaultEntry[], bookmark: Bookmark): VaultMatchResult[] {
  const seen = new Map<string, VaultMatchResult>();
  const candidateUrls = [bookmark.internalUrl, bookmark.externalUrl].filter((u): u is string => Boolean(u && u.trim()));

  // Direct bookmarkId match gets highest priority
  for (const entry of entries) {
    if (entry.bookmarkId && entry.bookmarkId === bookmark.id) {
      seen.set(entry.id, { entry, score: 110, matchedUri: entry.urls[0]?.uri ?? '' });
    }
  }

  for (const url of candidateUrls) {
    for (const match of matchVaultEntriesForUrl(entries, url)) {
      const existing = seen.get(match.entry.id);
      if (!existing || match.score > existing.score) {
        seen.set(match.entry.id, match);
      }
    }
  }

  return [...seen.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.entry.lastUsedAt ?? b.entry.updatedAt) - (a.entry.lastUsedAt ?? a.entry.updatedAt);
  });
}

export function sanitizePasswordHistory(raw: unknown): VaultPasswordHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const items: VaultPasswordHistoryItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<VaultPasswordHistoryItem>;
    if (typeof rec.password !== 'string' || !rec.password) continue;
    const username = typeof rec.username === 'string' ? rec.username : '';
    const archivedAt = typeof rec.archivedAt === 'number' && Number.isFinite(rec.archivedAt) ? rec.archivedAt : Date.now();
    const reason = rec.reason === 'conflict' ? 'conflict' : 'update';
    const key = `${username}|${rec.password}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ username, password: rec.password, archivedAt, reason });
  }
  return items.sort((a, b) => b.archivedAt - a.archivedAt).slice(0, MAX_PASSWORD_HISTORY);
}

export function archivePasswordItem(
  existingHistory: VaultPasswordHistoryItem[] | undefined,
  item: VaultPasswordHistoryItem,
): VaultPasswordHistoryItem[] {
  return sanitizePasswordHistory([item, ...(existingHistory ?? [])]);
}

export function sanitizeVaultEntry(raw: unknown, now = Date.now()): VaultEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<VaultEntry>;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : createVaultId();
  const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 120) : '';
  const username = typeof rec.username === 'string' ? rec.username.trim().slice(0, 200) : '';
  const password = typeof rec.password === 'string' ? rec.password : '';
  const urls = normalizeUriRules(rec.urls);
  if (!title && urls.length === 0 && !username && !password) return null;

  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now;
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now;
  const lastUsedAt = typeof rec.lastUsedAt === 'number' && Number.isFinite(rec.lastUsedAt) ? rec.lastUsedAt : undefined;
  const notes = typeof rec.notes === 'string' && rec.notes.trim() ? rec.notes.slice(0, 2000) : undefined;
  const totpSecret = typeof rec.totpSecret === 'string' && rec.totpSecret.trim() ? rec.totpSecret.trim().slice(0, 512) : undefined;
  const bookmarkId = typeof rec.bookmarkId === 'string' && rec.bookmarkId.trim() ? rec.bookmarkId.trim() : undefined;
  const passwordHistory = sanitizePasswordHistory(rec.passwordHistory);

  return {
    id,
    title: title || (urls[0] ? parseSafeUrl(urls[0].uri)?.hostname ?? urls[0].uri : username || '未命名凭证'),
    urls,
    username,
    password,
    ...(totpSecret ? { totpSecret } : {}),
    ...(notes ? { notes } : {}),
    ...(bookmarkId ? { bookmarkId } : {}),
    ...(passwordHistory.length ? { passwordHistory } : {}),
    createdAt,
    updatedAt,
    ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
  };
}

export function sanitizeVaultState(raw: unknown, now = Date.now()): VaultState {
  if (!raw || typeof raw !== 'object') return createEmptyVaultState(now);
  const rec = raw as Partial<VaultState>;
  const entries: VaultEntry[] = [];
  const entryIds = new Set<string>();
  if (Array.isArray(rec.entries)) {
    for (const item of rec.entries) {
      const clean = sanitizeVaultEntry(item, now);
      if (clean && !entryIds.has(clean.id)) {
        entryIds.add(clean.id);
        entries.push(clean);
      }
    }
  }
  const tombstones: VaultTombstone[] = [];
  const tombIds = new Set<string>();
  if (Array.isArray(rec.tombstones)) {
    for (const item of rec.tombstones) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Partial<VaultTombstone>;
      if (typeof t.id !== 'string' || !t.id.trim()) continue;
      const deletedAt = typeof t.deletedAt === 'number' && Number.isFinite(t.deletedAt) ? t.deletedAt : now;
      if (now - deletedAt > VAULT_TOMBSTONE_TTL_MS) continue;
      if (tombIds.has(t.id)) continue;
      tombIds.add(t.id);
      tombstones.push({ id: t.id, deletedAt });
    }
  }
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now;
  return { version: 1, entries, tombstones, updatedAt };
}

/**
 * Merge two versions of the same VaultEntry.
 * Never loses a password: if credentials differ, winner is the newer updatedAt and
 * the other side's credential is archived into passwordHistory with reason='conflict'.
 */
export function mergeSingleVaultEntry(
  existing: VaultEntry,
  incoming: VaultEntry,
  now = Date.now(),
): { entry: VaultEntry; conflictArchived: boolean } {
  const incomingWins = incoming.updatedAt >= existing.updatedAt;
  const winner = incomingWins ? incoming : existing;
  const loser = incomingWins ? existing : incoming;

  // Merge URLs as union preserving rules
  const mergedUrls = normalizeUriRules([...winner.urls, ...loser.urls]);

  // Combine password histories from both sides
  let history = sanitizePasswordHistory([
    ...(winner.passwordHistory ?? []),
    ...(loser.passwordHistory ?? []),
  ]);

  let conflictArchived = false;
  const credentialDiffers =
    (loser.password && loser.password !== winner.password) ||
    (loser.username !== winner.username && loser.password);

  if (credentialDiffers) {
    history = archivePasswordItem(history, {
      username: loser.username,
      password: loser.password,
      archivedAt: loser.updatedAt || now,
      reason: 'conflict',
    });
    conflictArchived = true;
  }

  const lastUsedAt = Math.max(existing.lastUsedAt ?? 0, incoming.lastUsedAt ?? 0) || undefined;
  const mergedTotp = winner.totpSecret ?? loser.totpSecret;

  return {
    conflictArchived,
    entry: {
      ...winner,
      urls: mergedUrls,
      ...(mergedTotp ? { totpSecret: mergedTotp } : {}),
      createdAt: Math.min(existing.createdAt, incoming.createdAt),
      updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
      ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
      ...(history.length ? { passwordHistory: history } : {}),
    },
  };
}

/**
 * Merge two VaultStates (e.g. server state + client offline changes).
 * Handles additions, concurrent edits (preserving conflicted passwords in passwordHistory),
 * and tombstone deletions cleanly.
 */
export function mergeVaultStates(
  base: VaultState,
  incoming: VaultState,
  now = Date.now(),
): { state: VaultState; conflicts: string[] } {
  const tombMap = new Map<string, number>();
  for (const t of [...base.tombstones, ...incoming.tombstones]) {
    if (now - t.deletedAt > VAULT_TOMBSTONE_TTL_MS) continue;
    const prev = tombMap.get(t.id) ?? 0;
    if (t.deletedAt > prev) tombMap.set(t.id, t.deletedAt);
  }

  const baseMap = new Map(base.entries.map(e => [e.id, e]));
  const incMap = new Map(incoming.entries.map(e => [e.id, e]));
  const allIds = new Set([...baseMap.keys(), ...incMap.keys()]);

  const mergedEntries: VaultEntry[] = [];
  const conflicts: string[] = [];

  for (const id of allIds) {
    const a = baseMap.get(id);
    const b = incMap.get(id);
    const deletedAt = tombMap.get(id) ?? 0;

    let candidate: VaultEntry;
    if (a && b) {
      const merged = mergeSingleVaultEntry(a, b, now);
      candidate = merged.entry;
      if (merged.conflictArchived) conflicts.push(id);
    } else {
      candidate = (a ?? b)!;
    }

    // If tombstone is newer than the latest entry update, keep it deleted
    if (deletedAt > candidate.updatedAt) {
      continue;
    }
    // Otherwise entry survived or was re-created/edited after deletion
    if (deletedAt > 0) {
      tombMap.delete(id);
    }
    mergedEntries.push(candidate);
  }

  mergedEntries.sort((a, b) => b.updatedAt - a.updatedAt);

  const tombstones: VaultTombstone[] = [...tombMap.entries()]
    .map(([id, deletedAt]) => ({ id, deletedAt }))
    .sort((a, b) => b.deletedAt - a.deletedAt);

  return {
    conflicts,
    state: {
      version: 1,
      entries: mergedEntries,
      tombstones,
      updatedAt: Math.max(now, base.updatedAt, incoming.updatedAt),
    },
  };
}

export interface PasswordGenOptions {
  length?: number;
  uppercase?: boolean;
  lowercase?: boolean;
  digits?: boolean;
  symbols?: boolean;
}

export function generateStrongPassword(options?: PasswordGenOptions): string {
  const length = Math.max(8, Math.min(64, options?.length ?? 16));
  const useUpper = options?.uppercase !== false;
  const useLower = options?.lowercase !== false;
  const useDigits = options?.digits !== false;
  const useSymbols = options?.symbols !== false;

  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_+=';

  const pools: string[] = [];
  if (useUpper) pools.push(upper);
  if (useLower) pools.push(lower);
  if (useDigits) pools.push(digits);
  if (useSymbols) pools.push(symbols);
  if (pools.length === 0) pools.push(lower, digits);

  const all = pools.join('');
  const randInt = (max: number): number => {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(1);
      crypto.getRandomValues(arr);
      return arr[0] % max;
    }
    return Math.floor(Math.random() * max);
  };

  const chars: string[] = [];
  for (const pool of pools) {
    chars.push(pool[randInt(pool.length)]);
  }
  while (chars.length < length) {
    chars.push(all[randInt(all.length)]);
  }
  // Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Parse Chrome / Edge exported passwords CSV (`name,url,username,password,note`). */
export function parseChromePasswordsCsv(csvText: string, now = Date.now()): VaultEntry[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some(cell => cell.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];

  const header = rows[0].map(h => h.trim().toLowerCase());
  const idxName = header.findIndex(h => h === 'name' || h === 'title');
  const idxUrl = header.findIndex(h => h === 'url' || h === 'origin' || h === 'website');
  const idxUser = header.findIndex(h => h === 'username' || h === 'login' || h === 'account');
  const idxPass = header.findIndex(h => h === 'password');
  const idxNote = header.findIndex(h => h === 'note' || h === 'notes');
  if (idxUrl === -1 || idxPass === -1) return [];

  const results: VaultEntry[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cols = rows[r];
    const rawUrl = (cols[idxUrl] ?? '').trim();
    const password = cols[idxPass] ?? '';
    const username = idxUser >= 0 ? (cols[idxUser] ?? '').trim() : '';
    const title = idxName >= 0 ? (cols[idxName] ?? '').trim() : '';
    const notes = idxNote >= 0 ? (cols[idxNote] ?? '').trim() : '';
    if (!rawUrl && !password) continue;

    const normalizedRule = normalizeCapturedUrl(rawUrl);
    const urls = normalizedRule ? [normalizedRule] : [];
    const parsed = parseSafeUrl(rawUrl);
    results.push({
      id: createVaultId(),
      title: title || parsed?.hostname || rawUrl || '导入凭证',
      urls,
      username,
      password,
      ...(notes ? { notes } : {}),
      createdAt: now,
      updatedAt: now,
    });
  }
  return results;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Export Vault entries to Chrome / Edge compatible CSV (`name,url,username,password,note`). */
export function exportVaultToChromeCsv(entries: VaultEntry[]): string {
  const lines = ['name,url,username,password,note'];
  for (const entry of entries) {
    const primaryUrl = entry.urls[0]?.uri ?? '';
    const extraUrls = entry.urls.slice(1).map(u => u.uri);
    const mergedNotes = [
      entry.notes ?? '',
      extraUrls.length ? `其他网址: ${extraUrls.join(' ')}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(
      [
        escapeCsvCell(entry.title),
        escapeCsvCell(primaryUrl),
        escapeCsvCell(entry.username),
        escapeCsvCell(entry.password),
        escapeCsvCell(mergedNotes),
      ].join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Export Vault entries to structured JSON backup. */
export function exportVaultToJson(entries: VaultEntry[], now = Date.now()): string {
  return JSON.stringify(
    {
      app: 'SpaceNav Vault',
      formatVersion: 1,
      exportedAt: new Date(now).toISOString(),
      count: entries.length,
      entries,
    },
    null,
    2,
  );
}
