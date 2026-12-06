import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type UserRole = 'admin' | 'user';

export interface ServerUserRecord {
  id: string;
  username: string;
  passwordSalt: string;
  passwordHash: string;
  role: UserRole;
  createdAt: number;
  updatedAt: number;
}

export interface PublicServerUser {
  id: string;
  username: string;
  role: UserRole;
  createdAt: number;
}

export interface ServerAuthStore {
  version: 2;
  sessionSecret: string;
  allowRegistration: boolean;
  users: ServerUserRecord[];
}

export const SESSION_COOKIE_NAME = 'spacenav_session';
const SESSION_MAX_AGE_SECONDS = 90 * 24 * 60 * 60; // 90 days

const authLocks = new Map<string, Promise<void>>();

function withAuthLock<T>(dataDir: string, work: () => Promise<T>): Promise<T> {
  const key = path.resolve(dataDir);
  const prev = authLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  authLocks.set(key, next.then(() => undefined, () => undefined));
  return next;
}

function usersFilePath(dataDir: string): string {
  return path.join(dataDir, 'users.json');
}

function legacyConfigFilePath(dataDir: string): string {
  return path.join(dataDir, 'config.json');
}

export function getUserDataDir(dataDir: string, userId: string): string {
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(userId)) {
    throw new Error('无效的用户目录标识。');
  }
  return path.join(dataDir, 'users', userId);
}

export function toPublicUser(user: ServerUserRecord): PublicServerUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
  };
}

function hashPasswordWithSalt(password: string, saltHex: string): string {
  const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  return derived.toString('hex');
}

function verifyPasswordHash(candidate: string, saltHex: string, expectedHash: string): boolean {
  const candidateHash = hashPasswordWithSalt(candidate, saltHex);
  const a = Buffer.from(candidateHash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tempPath, filePath);
}

function validateUsername(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 32) {
    throw new Error('用户名长度需在 2 到 32 个字符之间。');
  }
  if (/[/\\:\x00-\x1f]/.test(trimmed)) {
    throw new Error('用户名不能包含斜杠、冒号或控制字符。');
  }
  return trimmed;
}

function validatePassword(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 4) {
    throw new Error('密码长度至少为 4 位。');
  }
  return trimmed;
}

function computeUserId(username: string): string {
  const lower = username.toLowerCase();
  if (/^[a-z0-9_-]{2,32}$/.test(lower)) {
    return lower;
  }
  return `u-${crypto.createHash('sha256').update(lower).digest('hex').slice(0, 16)}`;
}

async function moveIfExists(src: string, dest: string): Promise<void> {
  try {
    await fs.access(src);
  } catch {
    return;
  }
  try {
    await fs.access(dest);
    return; // Target already exists, do not overwrite
  } catch {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
  }
}

async function adoptLegacyDataIntoUser(dataDir: string, userId: string): Promise<void> {
  const userDir = getUserDataDir(dataDir, userId);
  await fs.mkdir(userDir, { recursive: true });
  await moveIfExists(path.join(dataDir, 'spacenav-data.json'), path.join(userDir, 'spacenav-data.json'));
  await moveIfExists(path.join(dataDir, 'history'), path.join(userDir, 'history'));
  await moveIfExists(path.join(dataDir, 'wallpapers'), path.join(userDir, 'wallpapers'));
  await fs.unlink(path.join(dataDir, 'webdav.json')).catch(() => undefined);
  await fs.unlink(legacyConfigFilePath(dataDir)).catch(() => undefined);
}

async function loadUnlockedAuthStore(dataDir: string): Promise<ServerAuthStore> {
  const filePath = usersFilePath(dataDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ServerAuthStore>;
    const sessionSecret = typeof parsed.sessionSecret === 'string' && parsed.sessionSecret.length >= 32
      ? parsed.sessionSecret
      : crypto.randomBytes(32).toString('hex');
    const users = Array.isArray(parsed.users) ? parsed.users : [];
    const allowRegistration = typeof parsed.allowRegistration === 'boolean' ? parsed.allowRegistration : true;
    const normalized: ServerAuthStore = {
      version: 2,
      sessionSecret,
      allowRegistration,
      users,
    };
    if (sessionSecret !== parsed.sessionSecret || parsed.version !== 2) {
      await atomicWriteJson(filePath, normalized);
    }
    return normalized;
  } catch {
    // Attempt migration from legacy single-user config.json
    let sessionSecret = crypto.randomBytes(32).toString('hex');
    let legacyPasswordSalt: string | undefined;
    let legacyPasswordHash: string | undefined;
    try {
      const oldRaw = await fs.readFile(legacyConfigFilePath(dataDir), 'utf8');
      const oldCfg = JSON.parse(oldRaw) as {
        sessionSecret?: string;
        passwordSalt?: string;
        passwordHash?: string;
      };
      if (typeof oldCfg.sessionSecret === 'string' && oldCfg.sessionSecret.length >= 32) {
        sessionSecret = oldCfg.sessionSecret;
      }
      if (typeof oldCfg.passwordSalt === 'string' && typeof oldCfg.passwordHash === 'string') {
        legacyPasswordSalt = oldCfg.passwordSalt;
        legacyPasswordHash = oldCfg.passwordHash;
      }
    } catch {
      // No legacy config
    }

    const users: ServerUserRecord[] = [];
    const now = Date.now();
    const envPassword = process.env.SPACENAV_PASSWORD?.trim();
    const envUsername = process.env.SPACENAV_USERNAME?.trim() || 'admin';

    if (legacyPasswordSalt && legacyPasswordHash) {
      const adminUser: ServerUserRecord = {
        id: 'admin',
        username: 'admin',
        passwordSalt: legacyPasswordSalt,
        passwordHash: legacyPasswordHash,
        role: 'admin',
        createdAt: now,
        updatedAt: now,
      };
      users.push(adminUser);
      await adoptLegacyDataIntoUser(dataDir, adminUser.id);
    } else if (envPassword) {
      const username = validateUsername(envUsername);
      const id = computeUserId(username);
      const salt = crypto.randomBytes(16).toString('hex');
      const adminUser: ServerUserRecord = {
        id,
        username,
        passwordSalt: salt,
        passwordHash: hashPasswordWithSalt(validatePassword(envPassword), salt),
        role: 'admin',
        createdAt: now,
        updatedAt: now,
      };
      users.push(adminUser);
      await adoptLegacyDataIntoUser(dataDir, adminUser.id);
    }

    const store: ServerAuthStore = {
      version: 2,
      sessionSecret,
      allowRegistration: true,
      users,
    };
    await atomicWriteJson(filePath, store);
    return store;
  }
}

export function loadOrInitAuthStore(dataDir: string): Promise<ServerAuthStore> {
  return withAuthLock(dataDir, () => loadUnlockedAuthStore(dataDir));
}

export function verifyUserCredentials(
  store: ServerAuthStore,
  username: string,
  password: string,
): ServerUserRecord | null {
  const normalized = username.trim().toLowerCase();
  if (!normalized || !password) return null;
  const user = store.users.find(u => u.username.toLowerCase() === normalized);
  if (!user) return null;
  if (!verifyPasswordHash(password, user.passwordSalt, user.passwordHash)) return null;
  return user;
}

export function registerServerUser(
  dataDir: string,
  input: { username: string; password: string; role?: UserRole; byAdmin?: boolean },
): Promise<{ store: ServerAuthStore; user: ServerUserRecord }> {
  return withAuthLock(dataDir, async () => {
    const store = await loadUnlockedAuthStore(dataDir);
    const isFirstUser = store.users.length === 0;

    if (!isFirstUser && !store.allowRegistration && !input.byAdmin) {
      throw new Error('当前服务端已关闭自助注册，请联系管理员添加账号。');
    }

    const username = validateUsername(input.username);
    const password = validatePassword(input.password);

    if (store.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error(`用户名「${username}」已存在。`);
    }

    let id = computeUserId(username);
    while (store.users.some(u => u.id === id)) {
      id = `u-${crypto.randomBytes(6).toString('hex')}`;
    }

    const now = Date.now();
    const salt = crypto.randomBytes(16).toString('hex');
    const user: ServerUserRecord = {
      id,
      username,
      passwordSalt: salt,
      passwordHash: hashPasswordWithSalt(password, salt),
      role: isFirstUser ? 'admin' : (input.byAdmin && input.role === 'admin' ? 'admin' : 'user'),
      createdAt: now,
      updatedAt: now,
    };

    const nextStore: ServerAuthStore = {
      ...store,
      users: [...store.users, user],
    };

    if (isFirstUser) {
      await adoptLegacyDataIntoUser(dataDir, user.id);
    } else {
      await fs.mkdir(getUserDataDir(dataDir, user.id), { recursive: true });
    }

    await atomicWriteJson(usersFilePath(dataDir), nextStore);
    return { store: nextStore, user };
  });
}

export function updateUserPassword(
  dataDir: string,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<{ store: ServerAuthStore; user: ServerUserRecord }> {
  return withAuthLock(dataDir, async () => {
    const store = await loadUnlockedAuthStore(dataDir);
    const idx = store.users.findIndex(u => u.id === userId);
    if (idx < 0) throw new Error('用户不存在。');

    const user = store.users[idx];
    if (!currentPassword || !verifyPasswordHash(currentPassword, user.passwordSalt, user.passwordHash)) {
      throw new Error('当前密码不正确。');
    }

    const validatedNew = validatePassword(newPassword);
    const salt = crypto.randomBytes(16).toString('hex');
    const updatedUser: ServerUserRecord = {
      ...user,
      passwordSalt: salt,
      passwordHash: hashPasswordWithSalt(validatedNew, salt),
      updatedAt: Math.max(Date.now(), user.updatedAt + 1),
    };

    const nextUsers = [...store.users];
    nextUsers[idx] = updatedUser;
    const nextStore: ServerAuthStore = { ...store, users: nextUsers };
    await atomicWriteJson(usersFilePath(dataDir), nextStore);
    return { store: nextStore, user: updatedUser };
  });
}

export function updateAuthSettings(
  dataDir: string,
  patch: { allowRegistration?: boolean },
): Promise<ServerAuthStore> {
  return withAuthLock(dataDir, async () => {
    const store = await loadUnlockedAuthStore(dataDir);
    const nextStore: ServerAuthStore = {
      ...store,
      ...(typeof patch.allowRegistration === 'boolean' ? { allowRegistration: patch.allowRegistration } : {}),
    };
    await atomicWriteJson(usersFilePath(dataDir), nextStore);
    return nextStore;
  });
}

export function deleteServerUser(
  dataDir: string,
  targetUserId: string,
  actingUserId: string,
): Promise<ServerAuthStore> {
  return withAuthLock(dataDir, async () => {
    if (targetUserId === actingUserId) {
      throw new Error('不能删除当前正在登录的管理员账号。');
    }
    const store = await loadUnlockedAuthStore(dataDir);
    const target = store.users.find(u => u.id === targetUserId);
    if (!target) {
      throw new Error('目标用户不存在。');
    }
    const nextStore: ServerAuthStore = {
      ...store,
      users: store.users.filter(u => u.id !== targetUserId),
    };
    await atomicWriteJson(usersFilePath(dataDir), nextStore);
    await fs.rm(getUserDataDir(dataDir, targetUserId), { recursive: true, force: true }).catch(() => undefined);
    return nextStore;
  });
}

function signTokenPayload(payload: string, store: ServerAuthStore, user: ServerUserRecord): string {
  const key = `${store.sessionSecret}:${user.passwordHash}`;
  return crypto.createHmac('sha256', key).update(payload).digest('hex');
}

export function createSessionToken(store: ServerAuthStore, user: ServerUserRecord, now = Date.now()): string {
  const expiresAt = now + SESSION_MAX_AGE_SECONDS * 1000;
  const payload = `${user.id}.${user.updatedAt}.${now}.${expiresAt}`;
  const signature = signTokenPayload(payload, store, user);
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  token: string | undefined,
  store: ServerAuthStore,
  now = Date.now(),
): ServerUserRecord | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 5) return null;
  const [userId, versionStr, issuedStr, expiresStr, sig] = parts;
  const expiresAt = Number(expiresStr);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;

  const user = store.users.find(u => u.id === userId);
  if (!user) return null;
  if (String(user.updatedAt) !== versionStr) return null;

  const payload = `${userId}.${versionStr}.${issuedStr}.${expiresStr}`;
  const expectedSig = signTokenPayload(payload, store, user);
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length || a.length === 0) return null;
  return crypto.timingSafeEqual(a, b) ? user : null;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function authenticateRequest(req: IncomingMessage, store: ServerAuthStore): ServerUserRecord | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const bearerUser = verifySessionToken(bearerToken, store);
    if (bearerUser) return bearerUser;
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  return verifySessionToken(cookieToken, store);
}

export function setSessionCookie(res: ServerResponse, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; SameSite=Lax`,
  );
}

export function clearSessionCookie(res: ServerResponse): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`,
  );
}
