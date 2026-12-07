import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authenticateRequest,
  clearSessionCookie,
  createSessionToken,
  deleteServerUser,
  getUserDataDir,
  loadOrInitAuthStore,
  registerServerUser,
  setSessionCookie,
  toPublicUser,
  updateAuthSettings,
  updateUserPassword,
  verifyUserCredentials,
  type UserRole,
} from './auth.js';
import {
  createManualServerSnapshot,
  getServerHistorySnapshot,
  listServerHistorySnapshots,
  readServerNavigation,
  readServerWallpaper,
  restoreServerHistorySnapshot,
  saveServerNavigation,
  saveServerWallpaper,
} from './dataStore.js';
import { getOrFetchFavicon, saveUploadedFavicon } from './faviconService.js';
import { createExtensionZipArchive, createServerBackupArchive, getExtensionVersionInfo } from './backup.js';
import {
  deleteServerVaultEntry,
  readServerVault,
  syncServerVault,
  upsertServerVaultEntry,
} from './vaultStore.js';

export interface SpaceNavServerOptions {
  dataDir: string;
  distDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-Match, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Disposition');
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readRequestBodyBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error(`请求体超过最大限制 (${Math.round(maxBytes / 1024 / 1024)} MB)。`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req: IncomingMessage, maxBytes = 5 * 1024 * 1024): Promise<Record<string, unknown>> {
  const buf = await readRequestBodyBuffer(req, maxBytes);
  const text = buf.toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

export async function createSpaceNavServer(options: SpaceNavServerOptions): Promise<Server> {
  const dataDir = path.resolve(options.dataDir);
  const distDir = options.distDir ? path.resolve(options.distDir) : path.resolve(process.cwd(), 'dist');

  await fs.mkdir(dataDir, { recursive: true });
  let authStore = await loadOrInitAuthStore(dataDir);

  const server = http.createServer(async (req, res) => {
    applyCorsHeaders(req, res);
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;

      // 1. Public Auth Endpoints
      if (pathname === '/api/auth/session' && method === 'GET') {
        authStore = await loadOrInitAuthStore(dataDir);
        const user = authenticateRequest(req, authStore);
        sendJson(res, 200, {
          ok: true,
          serverMode: true,
          initialized: authStore.users.length > 0,
          allowRegistration: authStore.allowRegistration,
          authenticated: Boolean(user),
          user: user ? toPublicUser(user) : null,
        });
        return;
      }

      if (pathname === '/api/auth/register' && method === 'POST') {
        authStore = await loadOrInitAuthStore(dataDir);
        const actor = authenticateRequest(req, authStore);
        const body = await readJsonBody(req, 64 * 1024);
        const username = typeof body.username === 'string' ? body.username : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const { store, user } = await registerServerUser(dataDir, {
          username,
          password,
          byAdmin: actor?.role === 'admin',
        });
        authStore = store;
        const token = createSessionToken(authStore, user);
        setSessionCookie(res, token);
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          initialized: true,
          user: toPublicUser(user),
          token,
        });
        return;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        authStore = await loadOrInitAuthStore(dataDir);
        const body = await readJsonBody(req, 64 * 1024);
        const username = typeof body.username === 'string' ? body.username : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const user = verifyUserCredentials(authStore, username, password);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '用户名或密码不正确，请重试。' });
          return;
        }
        const token = createSessionToken(authStore, user);
        setSessionCookie(res, token);
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          initialized: true,
          user: toPublicUser(user),
          token,
        });
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        clearSessionCookie(res);
        sendJson(res, 200, { ok: true });
        return;
      }

      // 2. Protected API & User Wallpaper Asset Routes
      const isWallpaperAssetRoute = pathname.startsWith('/assets/wallpapers/') || pathname.startsWith('/api/wallpapers/');
      const isApiRoute = pathname.startsWith('/api/') || isWallpaperAssetRoute;

      if (isApiRoute) {
        authStore = await loadOrInitAuthStore(dataDir);
        const user = authenticateRequest(req, authStore);
        if (!user) {
          sendJson(res, 401, { ok: false, error: '未登录或会话已过期，请使用用户名和密码登录。' });
          return;
        }

        const userDir = getUserDataDir(dataDir, user.id);

        // Password update for current user
        if (pathname === '/api/auth/password' && method === 'POST') {
          const body = await readJsonBody(req, 64 * 1024);
          const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
          const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
          const updated = await updateUserPassword(dataDir, user.id, currentPassword, newPassword);
          authStore = updated.store;
          const nextToken = createSessionToken(authStore, updated.user);
          setSessionCookie(res, nextToken);
          sendJson(res, 200, {
            ok: true,
            token: nextToken,
            message: '当前账号密码已更新，其他端需使用新密码重新连接。',
          });
          return;
        }

        // Admin user management endpoints
        if (pathname === '/api/auth/users' && method === 'GET') {
          if (user.role !== 'admin') {
            sendJson(res, 403, { ok: false, error: '仅管理员可查看用户列表。' });
            return;
          }
          sendJson(res, 200, {
            ok: true,
            allowRegistration: authStore.allowRegistration,
            users: authStore.users.map(toPublicUser),
          });
          return;
        }

        if (pathname === '/api/auth/users' && method === 'POST') {
          if (user.role !== 'admin') {
            sendJson(res, 403, { ok: false, error: '仅管理员可新增用户。' });
            return;
          }
          const body = await readJsonBody(req, 64 * 1024);
          const username = typeof body.username === 'string' ? body.username : '';
          const password = typeof body.password === 'string' ? body.password : '';
          const role: UserRole = body.role === 'admin' ? 'admin' : 'user';
          const created = await registerServerUser(dataDir, { username, password, role, byAdmin: true });
          authStore = created.store;
          sendJson(res, 200, {
            ok: true,
            user: toPublicUser(created.user),
            users: authStore.users.map(toPublicUser),
          });
          return;
        }

        if (pathname === '/api/auth/settings' && method === 'PATCH') {
          if (user.role !== 'admin') {
            sendJson(res, 403, { ok: false, error: '仅管理员可修改注册设置。' });
            return;
          }
          const body = await readJsonBody(req, 64 * 1024);
          authStore = await updateAuthSettings(dataDir, {
            allowRegistration: typeof body.allowRegistration === 'boolean' ? body.allowRegistration : undefined,
          });
          sendJson(res, 200, {
            ok: true,
            allowRegistration: authStore.allowRegistration,
          });
          return;
        }

        const deleteUserMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)$/);
        if (deleteUserMatch && method === 'DELETE') {
          if (user.role !== 'admin') {
            sendJson(res, 403, { ok: false, error: '仅管理员可删除用户。' });
            return;
          }
          const targetId = decodeURIComponent(deleteUserMatch[1]);
          authStore = await deleteServerUser(dataDir, targetId, user.id);
          sendJson(res, 200, {
            ok: true,
            users: authStore.users.map(toPublicUser),
          });
          return;
        }

        if (pathname === '/api/admin/backup' && method === 'GET') {
          if (user.role !== 'admin') {
            sendJson(res, 403, { ok: false, error: '仅管理员可导出服务端完整备份。' });
            return;
          }
          const archive = await createServerBackupArchive(dataDir, user.username);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${archive.filename}"`,
            'Content-Length': String(archive.buffer.byteLength),
            'Cache-Control': 'no-store',
          });
          res.end(archive.buffer);
          return;
        }

        if (pathname === '/api/extension/version' && method === 'GET') {
          const info = await getExtensionVersionInfo(distDir);
          sendJson(res, 200, { ok: true, ...info }, { 'Cache-Control': 'no-store' });
          return;
        }

        if (pathname === '/api/extension/download' && method === 'GET') {
          const archive = await createExtensionZipArchive(distDir);
          if (!archive) {
            sendJson(res, 404, { ok: false, error: '当前服务端尚未包含浏览器扩展打包文件，请先构建后再下载。' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${archive.filename}"`,
            'Content-Length': String(archive.buffer.byteLength),
            'Cache-Control': 'no-store',
          });
          res.end(archive.buffer);
          return;
        }

        // Navigation data GET / PUT (per user)
        if (pathname === '/api/nav' && method === 'GET') {
          const { data, etag } = await readServerNavigation(userDir);
          if (req.headers['if-none-match'] && req.headers['if-none-match'] === etag) {
            res.writeHead(304, { ETag: etag });
            res.end();
            return;
          }
          sendJson(res, 200, data, { ETag: etag });
          return;
        }

        if (pathname === '/api/nav' && method === 'PUT') {
          const body = await readJsonBody(req, 10 * 1024 * 1024);
          const hasWrapper = body.data && typeof body.data === 'object';
          const navPayload = hasWrapper ? body.data : body;
          const mode = body.mode === 'replace' ? 'replace' : 'merge';
          const ifMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined;

          const result = await saveServerNavigation(userDir, navPayload, { ifMatch, mode });
          sendJson(
            res,
            200,
            {
              ok: true,
              data: result.data,
              etag: result.etag,
              merged: result.merged,
            },
            { ETag: result.etag },
          );
          return;
        }

        // Vault (Server-Side Encrypted Password Store, per user)
        if (pathname === '/api/vault/entries' && method === 'GET') {
          const sinceParam = parsedUrl.searchParams.get('since');
          const since = sinceParam ? Number(sinceParam) : undefined;
          const result = await readServerVault(dataDir, userDir, Number.isFinite(since) ? since : undefined);
          if (!since && req.headers['if-none-match'] && req.headers['if-none-match'] === result.etag) {
            res.writeHead(304, { ETag: result.etag });
            res.end();
            return;
          }
          sendJson(res, 200, { ok: true, ...result }, { ETag: result.etag });
          return;
        }

        if (pathname === '/api/vault/entries' && method === 'POST') {
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          const entryPayload = body.entry && typeof body.entry === 'object' ? body.entry : body;
          const baseUpdatedAt = typeof body.baseUpdatedAt === 'number' ? body.baseUpdatedAt : undefined;
          const result = await upsertServerVaultEntry(dataDir, userDir, entryPayload, { baseUpdatedAt });
          sendJson(res, 200, { ok: true, ...result }, { ETag: result.etag });
          return;
        }

        const vaultEntryMatch = pathname.match(/^\/api\/vault\/entries\/([^/]+)$/);
        if (vaultEntryMatch && method === 'PUT') {
          const entryId = decodeURIComponent(vaultEntryMatch[1]);
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          const entryPayload = body.entry && typeof body.entry === 'object' ? body.entry : body;
          const baseUpdatedAt = typeof body.baseUpdatedAt === 'number' ? body.baseUpdatedAt : undefined;
          const result = await upsertServerVaultEntry(dataDir, userDir, entryPayload, {
            idOverride: entryId,
            baseUpdatedAt,
          });
          sendJson(res, 200, { ok: true, ...result }, { ETag: result.etag });
          return;
        }

        if (vaultEntryMatch && method === 'DELETE') {
          const entryId = decodeURIComponent(vaultEntryMatch[1]);
          const result = await deleteServerVaultEntry(dataDir, userDir, entryId);
          sendJson(res, 200, { ok: true, ...result }, { ETag: result.etag });
          return;
        }

        if (pathname === '/api/vault/sync' && method === 'POST') {
          const body = await readJsonBody(req, 5 * 1024 * 1024);
          const result = await syncServerVault(dataDir, userDir, body);
          sendJson(res, 200, { ok: true, ...result }, { ETag: result.etag });
          return;
        }

        // History Snapshots (per user)
        if (pathname === '/api/history' && method === 'GET') {
          const items = await listServerHistorySnapshots(userDir);
          sendJson(res, 200, { ok: true, items });
          return;
        }

        if (pathname === '/api/history' && method === 'POST') {
          const created = await createManualServerSnapshot(userDir);
          sendJson(res, 200, { ok: true, ...created });
          return;
        }

        const historyRestoreMatch = pathname.match(/^\/api\/history\/([^/]+)\/restore$/);
        if (historyRestoreMatch && method === 'POST') {
          const filename = decodeURIComponent(historyRestoreMatch[1]);
          const restored = await restoreServerHistorySnapshot(userDir, filename);
          sendJson(res, 200, { ok: true, ...restored }, { ETag: restored.etag });
          return;
        }

        const historyItemMatch = pathname.match(/^\/api\/history\/([^/]+)$/);
        if (historyItemMatch && method === 'GET') {
          const filename = decodeURIComponent(historyItemMatch[1]);
          const record = await getServerHistorySnapshot(userDir, filename);
          sendJson(res, 200, { ok: true, record });
          return;
        }

        // Wallpapers GET / PUT (per user)
        if (isWallpaperAssetRoute) {
          const filename = decodeURIComponent(pathname.split('/').pop() || '');
          if (method === 'GET' || method === 'HEAD') {
            const wp = await readServerWallpaper(userDir, filename);
            if (!wp) {
              sendJson(res, 404, { ok: false, error: '壁纸文件不存在。' });
              return;
            }
            res.writeHead(200, {
              'Content-Type': wp.mime,
              'Content-Length': String(wp.buffer.byteLength),
              'Cache-Control': 'private, max-age=31536000, immutable',
            });
            if (method === 'HEAD') res.end();
            else res.end(wp.buffer);
            return;
          }

          if (method === 'PUT' || method === 'POST') {
            const buffer = await readRequestBodyBuffer(req, 16 * 1024 * 1024);
            const saved = await saveServerWallpaper(userDir, filename, buffer);
            sendJson(res, 200, { ok: true, ...saved });
            return;
          }
        }

        // Shared Favicon proxy & cache (GET fetch/proxy, POST upload from extension)
        if (pathname === '/api/favicon' && method === 'GET') {
          const targetUrl = parsedUrl.searchParams.get('url') || '';
          const icon = await getOrFetchFavicon(dataDir, targetUrl);
          if (!icon) {
            res.writeHead(404, { 'Cache-Control': 'private, max-age=600' });
            res.end();
            return;
          }
          res.writeHead(200, {
            'Content-Type': icon.mime,
            'Content-Length': String(icon.buffer.byteLength),
            'Cache-Control': 'private, max-age=604800',
          });
          res.end(icon.buffer);
          return;
        }

        if (pathname === '/api/favicon' && method === 'POST') {
          const contentType = String(req.headers['content-type'] || '');
          let targetUrl = parsedUrl.searchParams.get('url') || '';
          let imageBuffer: Buffer;
          let mimeHint: string | undefined;

          if (contentType.includes('application/json')) {
            const body = await readJsonBody(req, 1024 * 1024);
            if (!targetUrl && typeof body.url === 'string') targetUrl = body.url;
            const rawB64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
            mimeHint = typeof body.mime === 'string' ? body.mime : undefined;
            imageBuffer = Buffer.from(rawB64, 'base64');
          } else {
            imageBuffer = await readRequestBodyBuffer(req, 600 * 1024);
            mimeHint = contentType || undefined;
          }

          const saved = await saveUploadedFavicon(dataDir, targetUrl, imageBuffer, mimeHint);
          sendJson(res, 200, { ok: true, ...saved });
          return;
        }

        sendJson(res, 404, { ok: false, error: '未找到对应的 API 路由。' });
        return;
      }

      // 3. Static Frontend Hosting (dist/)
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405);
        res.end();
        return;
      }

      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidatePath = path.resolve(distDir, relPath);
      if (!candidatePath.startsWith(distDir)) {
        res.writeHead(403);
        res.end();
        return;
      }

      let targetFile = candidatePath;
      try {
        const stat = await fs.stat(targetFile);
        if (stat.isDirectory()) targetFile = path.join(targetFile, 'index.html');
      } catch {
        targetFile = path.join(distDir, 'index.html');
      }

      try {
        const content = await fs.readFile(targetFile);
        const ext = path.extname(targetFile).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const isHashedAsset = targetFile.includes(`${path.sep}assets${path.sep}`);
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
        if (method === 'HEAD') res.end();
        else res.end(content);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('前端静态资源尚未构建，请先运行 npm run build。');
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '服务器内部错误';
      if (!res.headersSent) {
        sendJson(res, 400, { ok: false, error: message });
      } else {
        res.end();
      }
    }
  });

  return server;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  const port = Number(process.env.PORT || 3002);
  const host = process.env.HOST || '0.0.0.0';
  const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  const distDir = process.env.DIST_DIR || path.resolve(process.cwd(), 'dist');

  createSpaceNavServer({ dataDir, distDir }).then(server => {
    server.listen(port, host, () => {
      console.log(`[SpaceNav Server] 已启动: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
      console.log(`[SpaceNav Server] 数据持久化目录: ${dataDir}`);
    });
  }).catch(err => {
    console.error('[SpaceNav Server] 启动失败:', err);
    process.exit(1);
  });
}
