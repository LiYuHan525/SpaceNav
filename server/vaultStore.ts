import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  archivePasswordItem,
  createEmptyVaultState,
  createVaultId,
  mergeSingleVaultEntry,
  mergeVaultStates,
  sanitizeVaultEntry,
  sanitizeVaultState,
  type VaultEntry,
  type VaultState,
  type VaultTombstone,
} from '../src/vault.js';

const VAULT_FILENAME = 'spacenav-vault.enc.json';
const MASTER_KEY_FILENAME = '.vault-master.key';
const MAX_VAULT_HISTORY = 20;

interface EncryptedVaultEnvelope {
  version: 1;
  algorithm: 'aes-256-gcm';
  iv: string;
  authTag: string;
  ciphertext: string;
  updatedAt: number;
}

const vaultQueues = new Map<string, Promise<void>>();
const masterKeyCache = new Map<string, Buffer>();

function withVaultLock<T>(userDir: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(userDir);
  const prev = vaultQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  vaultQueues.set(key, next.then(() => undefined, () => undefined));
  return next;
}

async function atomicWriteFile(filePath: string, content: string | Buffer, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  await fs.writeFile(tempPath, content, mode ? { mode } : undefined);
  await fs.rename(tempPath, filePath);
}

function computeEtag(text: string): string {
  const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
  return `"v-${hash}"`;
}

async function resolveVaultKey(rootDataDir: string): Promise<Buffer> {
  const envKey = process.env.SPACENAV_VAULT_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(`spacenav-vault-env:${envKey}`).digest();
  }

  const resolvedRoot = path.resolve(rootDataDir);
  const cached = masterKeyCache.get(resolvedRoot);
  if (cached) return cached;

  const keyFile = path.join(resolvedRoot, MASTER_KEY_FILENAME);
  try {
    const hex = (await fs.readFile(keyFile, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      const buf = Buffer.from(hex, 'hex');
      masterKeyCache.set(resolvedRoot, buf);
      return buf;
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  const generated = crypto.randomBytes(32);
  await atomicWriteFile(keyFile, generated.toString('hex'), 0o600);
  masterKeyCache.set(resolvedRoot, generated);
  return generated;
}

function encryptVaultState(state: VaultState, key: Buffer): EncryptedVaultEnvelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(state), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    updatedAt: state.updatedAt,
  };
}

function decryptVaultEnvelope(envelope: EncryptedVaultEnvelope, key: Buffer): VaultState {
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return sanitizeVaultState(JSON.parse(decrypted));
}

function vaultFilePath(userDir: string): string {
  return path.join(userDir, VAULT_FILENAME);
}

function vaultHistoryDirPath(userDir: string): string {
  return path.join(userDir, 'vault-history');
}

async function readVaultUnlocked(
  rootDataDir: string,
  userDir: string,
): Promise<{ state: VaultState; etag: string; rawText: string | null }> {
  const filePath = vaultFilePath(userDir);
  try {
    const rawText = await fs.readFile(filePath, 'utf8');
    const envelope = JSON.parse(rawText) as EncryptedVaultEnvelope;
    const key = await resolveVaultKey(rootDataDir);
    const state = decryptVaultEnvelope(envelope, key);
    return { state, etag: computeEtag(rawText), rawText };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const empty = createEmptyVaultState(0);
      return { state: empty, etag: computeEtag('empty'), rawText: null };
    }
    throw err;
  }
}

async function pruneVaultHistory(userDir: string): Promise<void> {
  const dir = vaultHistoryDirPath(userDir);
  try {
    const files = (await fs.readdir(dir)).filter(f => f.endsWith('.enc.json')).sort((a, b) => b.localeCompare(a));
    for (const file of files.slice(MAX_VAULT_HISTORY)) {
      await fs.unlink(path.join(dir, file)).catch(() => undefined);
    }
  } catch {
    // Ignore history cleanup errors
  }
}

async function writeVaultUnlocked(
  rootDataDir: string,
  userDir: string,
  nextState: VaultState,
  previousRawText: string | null,
): Promise<{ state: VaultState; etag: string }> {
  const key = await resolveVaultKey(rootDataDir);
  if (previousRawText) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const histPath = path.join(vaultHistoryDirPath(userDir), `vault-${stamp}.enc.json`);
    await atomicWriteFile(histPath, previousRawText).catch(() => undefined);
    await pruneVaultHistory(userDir);
  }
  const envelope = encryptVaultState(nextState, key);
  const rawText = JSON.stringify(envelope, null, 2);
  await atomicWriteFile(vaultFilePath(userDir), rawText);
  return { state: nextState, etag: computeEtag(rawText) };
}

export function readServerVault(
  rootDataDir: string,
  userDir: string,
  since?: number,
): Promise<{ entries: VaultEntry[]; tombstones: VaultTombstone[]; updatedAt: number; etag: string }> {
  return withVaultLock(userDir, async () => {
    const { state, etag } = await readVaultUnlocked(rootDataDir, userDir);
    if (typeof since === 'number' && Number.isFinite(since) && since > 0) {
      return {
        entries: state.entries.filter(e => e.updatedAt > since),
        tombstones: state.tombstones.filter(t => t.deletedAt > since),
        updatedAt: state.updatedAt,
        etag,
      };
    }
    return {
      entries: state.entries,
      tombstones: state.tombstones,
      updatedAt: state.updatedAt,
      etag,
    };
  });
}

export function upsertServerVaultEntry(
  rootDataDir: string,
  userDir: string,
  incomingRaw: unknown,
  options?: { idOverride?: string; baseUpdatedAt?: number },
): Promise<{ entry: VaultEntry; conflictArchived: boolean; etag: string; updatedAt: number }> {
  return withVaultLock(userDir, async () => {
    const now = Date.now();
    const { state, rawText } = await readVaultUnlocked(rootDataDir, userDir);
    const baseObj = incomingRaw && typeof incomingRaw === 'object' ? { ...(incomingRaw as Record<string, unknown>) } : {};
    if (options?.idOverride) baseObj.id = options.idOverride;
    if (typeof baseObj.id !== 'string' || !baseObj.id.trim()) baseObj.id = createVaultId();

    const incoming = sanitizeVaultEntry({ ...baseObj, updatedAt: now }, now);
    if (!incoming) {
      throw new Error('凭证内容无效，请至少填写名称、网址或账号密码。');
    }

    const idx = state.entries.findIndex(e => e.id === incoming.id);
    let finalEntry = incoming;
    let conflictArchived = false;

    if (idx >= 0) {
      const existing = state.entries[idx];
      const isConcurrentConflict =
        typeof options?.baseUpdatedAt === 'number' &&
        Number.isFinite(options.baseUpdatedAt) &&
        options.baseUpdatedAt < existing.updatedAt;

      if (isConcurrentConflict) {
        const merged = mergeSingleVaultEntry(existing, { ...incoming, updatedAt: Math.max(now, existing.updatedAt + 1) }, now);
        finalEntry = merged.entry;
        conflictArchived = merged.conflictArchived;
      } else {
        let history = existing.passwordHistory ?? [];
        if (existing.password && existing.password !== incoming.password) {
          history = archivePasswordItem(history, {
            username: existing.username,
            password: existing.password,
            archivedAt: now,
            reason: 'update',
          });
        }
        finalEntry = {
          ...incoming,
          createdAt: existing.createdAt,
          updatedAt: Math.max(now, existing.updatedAt + 1),
          ...(history.length ? { passwordHistory: history } : {}),
        };
      }
    }

    const nextEntries = idx >= 0
      ? state.entries.map((e, i) => (i === idx ? finalEntry : e))
      : [finalEntry, ...state.entries];
    const nextTombstones = state.tombstones.filter(t => t.id !== finalEntry.id);
    const nextState: VaultState = {
      version: 1,
      entries: nextEntries,
      tombstones: nextTombstones,
      updatedAt: Math.max(now, state.updatedAt + 1),
    };

    const written = await writeVaultUnlocked(rootDataDir, userDir, nextState, rawText);
    return {
      entry: finalEntry,
      conflictArchived,
      etag: written.etag,
      updatedAt: written.state.updatedAt,
    };
  });
}

export function deleteServerVaultEntry(
  rootDataDir: string,
  userDir: string,
  entryId: string,
): Promise<{ tombstone: VaultTombstone; etag: string; updatedAt: number }> {
  return withVaultLock(userDir, async () => {
    const now = Date.now();
    const { state, rawText } = await readVaultUnlocked(rootDataDir, userDir);
    const tombstone: VaultTombstone = { id: entryId, deletedAt: now };
    const nextEntries = state.entries.filter(e => e.id !== entryId);
    const nextTombstones = [tombstone, ...state.tombstones.filter(t => t.id !== entryId)];
    const nextState: VaultState = {
      version: 1,
      entries: nextEntries,
      tombstones: nextTombstones,
      updatedAt: Math.max(now, state.updatedAt + 1),
    };
    const written = await writeVaultUnlocked(rootDataDir, userDir, nextState, rawText);
    return { tombstone, etag: written.etag, updatedAt: written.state.updatedAt };
  });
}

export function syncServerVault(
  rootDataDir: string,
  userDir: string,
  incomingRaw: unknown,
): Promise<{ entries: VaultEntry[]; tombstones: VaultTombstone[]; conflicts: string[]; updatedAt: number; etag: string }> {
  return withVaultLock(userDir, async () => {
    const now = Date.now();
    const { state: serverState, rawText } = await readVaultUnlocked(rootDataDir, userDir);
    const clientState = sanitizeVaultState(incomingRaw, now);
    const { state: mergedState, conflicts } = mergeVaultStates(serverState, clientState, now);

    // Check whether anything actually changed compared to current server state
    const serverSig = JSON.stringify({ entries: serverState.entries, tombstones: serverState.tombstones });
    const mergedSig = JSON.stringify({ entries: mergedState.entries, tombstones: mergedState.tombstones });
    if (rawText && serverSig === mergedSig) {
      return {
        entries: serverState.entries,
        tombstones: serverState.tombstones,
        conflicts,
        updatedAt: serverState.updatedAt,
        etag: computeEtag(rawText),
      };
    }

    const written = await writeVaultUnlocked(rootDataDir, userDir, mergedState, rawText);
    return {
      entries: written.state.entries,
      tombstones: written.state.tombstones,
      conflicts,
      updatedAt: written.state.updatedAt,
      etag: written.etag,
    };
  });
}
