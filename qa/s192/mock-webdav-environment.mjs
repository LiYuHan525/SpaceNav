import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import * as model from '../../.test-build/model.js';
import * as webdav from '../../.test-build/webdav.js';
import * as historySnapshot from '../../.test-build/historySnapshot.js';
import { createCanonicalDataFingerprint } from './baseline-data.mjs';

/**
 * Environment A: Deterministic Mock WebDAV Server
 */
export function createMockWebDavServer(options = {}) {
  // Server state
  const state = {
    // Mode: 'rfc' (strict If-Match) | 'alist' (ignores If-Match)
    mode: options.mode || 'rfc',
    
    // File storage: path -> { content: Buffer, etag: string, modified: Date }
    files: new Map(),

    // Directory tree
    directories: new Set(['/SpaceNav/', '/SpaceNav/history/', '/SpaceNav/assets/', '/SpaceNav/assets/wallpapers/']),

    // ETag tracking
    currentMainEtag: '"init-etag-1"',
    
    // Fault injection flags
    faults: {
      getDelayMs: options.getDelayMs || 0,
      putDelayMs: options.putDelayMs || 0,
      failNextGet: null, // { status: number, body?: string }
      failNextPut: null, // { status: number, body?: string }
      failHistoryPut: false,
      failHistoryMkcol: false,
      failWallpaperPut: false,
      corruptNextGetJson: false,
      abortNextGet: false,
      abortNextPut: false,
      timeoutNextPut: false,
    },

    // Metrics & Traffic Tracking
    metrics: {
      totalRequests: 0,
      getCount: 0,
      mainPutCount: 0,
      historyPutCount: 0,
      propfindCount: 0,
      mkcolCount: 0,
      wallpaperPutCount: 0,
      wallpaperGetCount: 0,
      retriesObserved: 0,
      preconditionsFailedCount: 0,
      errorResponsesCount: 0,
      bytesReceived: 0,
      bytesSent: 0,
      requestLog: [],
    },
  };

  // Helper to normalize path
  function normalizePath(urlPath) {
    try {
      const decoded = decodeURIComponent(urlPath);
      return decoded.replace(/\/+/g, '/');
    } catch {
      return urlPath.replace(/\/+/g, '/');
    }
  }

  const server = http.createServer(async (req, res) => {
    state.metrics.totalRequests++;
    const method = req.method.toUpperCase();
    const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = normalizePath(parsedUrl.pathname);

    // Collect request body
    const bodyChunks = [];
    req.on('data', chunk => {
      bodyChunks.push(chunk);
      state.metrics.bytesReceived += chunk.length;
    });

    await new Promise(r => req.on('end', r));
    const rawBody = Buffer.concat(bodyChunks);

    const logEntry = {
      timestamp: Date.now(),
      method,
      pathname,
      headers: { ...req.headers },
      bodyLength: rawBody.length,
      responseStatus: 200,
    };
    state.metrics.requestLog.push(logEntry);

    // Helper to send response with metrics
    function sendRes(status, headers = {}, body = '') {
      logEntry.responseStatus = status;
      if (status >= 400) state.metrics.errorResponsesCount++;
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      state.metrics.bytesSent += buf.length;
      res.writeHead(status, headers);
      res.end(buf);
    }

    // 1. Check network aborts
    if (method === 'GET' && state.faults.abortNextGet) {
      state.faults.abortNextGet = false;
      req.socket.destroy();
      return;
    }
    if (method === 'PUT' && state.faults.abortNextPut) {
      state.faults.abortNextPut = false;
      req.socket.destroy();
      return;
    }

    // 2. Check delays
    if (method === 'GET' && state.faults.getDelayMs > 0) {
      await new Promise(r => setTimeout(r, state.faults.getDelayMs));
    }
    if (method === 'PUT' && state.faults.putDelayMs > 0) {
      await new Promise(r => setTimeout(r, state.faults.putDelayMs));
    }

    // 3. One-shot failure injections
    if (method === 'GET' && state.faults.failNextGet) {
      const f = state.faults.failNextGet;
      state.faults.failNextGet = null;
      return sendRes(f.status, { 'Content-Type': 'text/plain' }, f.body || `Injected error ${f.status}`);
    }
    if (method === 'PUT' && state.faults.failNextPut) {
      const f = state.faults.failNextPut;
      state.faults.failNextPut = null;
      return sendRes(f.status, { 'Content-Type': 'text/plain' }, f.body || `Injected error ${f.status}`);
    }

    // 4. MKCOL handling
    if (method === 'MKCOL') {
      state.metrics.mkcolCount++;
      if (pathname.includes('/history/') && state.faults.failHistoryMkcol) {
        return sendRes(500, {}, 'MKCOL history directory failed');
      }
      state.directories.add(pathname.endsWith('/') ? pathname : pathname + '/');
      return sendRes(201, {}, '');
    }

    // 5. PROPFIND handling (for listing snapshots)
    if (method === 'PROPFIND') {
      state.metrics.propfindCount++;
      const dir = pathname.endsWith('/') ? pathname : pathname + '/';
      const items = [];
      for (const [filePath, fileMeta] of state.files.entries()) {
        if (filePath.startsWith(dir) && filePath !== dir) {
          const subPath = filePath.slice(dir.length);
          // Only direct children if Depth: 1
          if (!subPath.includes('/')) {
            items.push({
              href: filePath,
              length: fileMeta.content.length,
              etag: fileMeta.etag,
            });
          }
        }
      }

      const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>${dir}</D:href>
    <D:propstat>
      <D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  ${items.map(item => `
  <D:response>
    <D:href>${item.href}</D:href>
    <D:propstat>
      <D:prop>
        <D:getcontentlength>${item.length}</D:getcontentlength>
        <D:getetag>${item.etag}</D:getetag>
        <D:resourcetype/>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`).join('')}
</D:multistatus>`;

      return sendRes(207, { 'Content-Type': 'application/xml; charset=utf-8' }, xml);
    }

    // 6. GET handling
    if (method === 'GET') {
      state.metrics.getCount++;

      if (pathname.includes('spacenav-data.json')) {
        const file = state.files.get(pathname);
        if (!file) {
          return sendRes(404, {}, 'File Not Found');
        }

        if (state.faults.corruptNextGetJson) {
          state.faults.corruptNextGetJson = false;
          return sendRes(200, {
            'Content-Type': 'application/json',
            ETag: file.etag,
          }, '{"version": 2, "brokenJson": [ truncated ...');
        }

        return sendRes(200, {
          'Content-Type': 'application/json',
          ETag: file.etag,
        }, file.content);
      }

      // Snapshot or wallpaper GET
      if (pathname.includes('/history/')) {
        const file = state.files.get(pathname);
        if (!file) return sendRes(404, {}, 'Snapshot Not Found');
        return sendRes(200, { 'Content-Type': 'application/json', ETag: file.etag }, file.content);
      }

      if (pathname.includes('/assets/wallpapers/')) {
        state.metrics.wallpaperGetCount++;
        const file = state.files.get(pathname);
        if (!file) return sendRes(404, {}, 'Wallpaper Not Found');
        return sendRes(200, { 'Content-Type': 'image/jpeg', ETag: file.etag }, file.content);
      }

      return sendRes(404, {}, 'Not Found');
    }

    // 7. PUT handling
    if (method === 'PUT') {
      // History snapshot PUT
      if (pathname.includes('/history/')) {
        state.metrics.historyPutCount++;
        if (state.faults.failHistoryPut) {
          return sendRes(500, {}, 'History PUT Simulated Failure');
        }
        const etag = `"${createHash('md5').update(rawBody).digest('hex')}"`;
        state.files.set(pathname, { content: rawBody, etag, modified: new Date() });
        return sendRes(201, { ETag: etag }, '');
      }

      // Wallpaper binary PUT
      if (pathname.includes('/assets/wallpapers/')) {
        state.metrics.wallpaperPutCount++;
        if (state.faults.failWallpaperPut) {
          return sendRes(500, {}, 'Wallpaper PUT Simulated Failure');
        }
        const etag = `"${createHash('md5').update(rawBody).digest('hex')}"`;
        state.files.set(pathname, { content: rawBody, etag, modified: new Date() });
        return sendRes(201, { ETag: etag }, '');
      }

      // Main JSON PUT
      if (pathname.includes('spacenav-data.json')) {
        state.metrics.mainPutCount++;
        const ifMatch = req.headers['if-match'];

        // Strict RFC check vs AList behavior
        if (state.mode === 'rfc') {
          const currentFile = state.files.get(pathname);
          const currentEtag = currentFile ? currentFile.etag : state.currentMainEtag;

          if (ifMatch && ifMatch !== currentEtag) {
            state.metrics.preconditionsFailedCount++;
            return sendRes(412, {}, 'Precondition Failed: ETag mismatch');
          }
        }
        // In 'alist' mode, If-Match is ignored entirely, and the PUT unconditionally overwrites!

        const newEtag = `"etag-${state.metrics.mainPutCount + 1}-${Date.now()}"`;
        state.currentMainEtag = newEtag;
        state.files.set(pathname, { content: rawBody, etag: newEtag, modified: new Date() });

        return sendRes(201, { ETag: newEtag }, '');
      }

      return sendRes(405, {}, 'Method Not Allowed');
    }

    // Default
    return sendRes(405, {}, 'Method Not Allowed');
  });

  return {
    server,
    state,
    async start() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const port = server.address().port;
      const baseUrl = `http://127.0.0.1:${port}/SpaceNav/`;
      return { port, baseUrl };
    },
    async stop() {
      server.closeAllConnections();
      await new Promise(r => server.close(r));
    },
    setFile(pathname, content, etag = '"etag-init"') {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
      state.files.set(normalizePath(pathname), { content: buf, etag, modified: new Date() });
    },
    getFile(pathname) {
      return state.files.get(normalizePath(pathname));
    },
    hasFile(pathname) {
      return state.files.has(normalizePath(pathname));
    },
    listHistoryFiles() {
      const res = [];
      for (const [k, v] of state.files.entries()) {
        if (k.includes('/history/') && k.endsWith('.json')) {
          res.push({ path: k, content: v.content.toString('utf8'), etag: v.etag });
        }
      }
      return res;
    },
  };
}

/**
 * Environment B: Dual Isolated Client Harness (Client A & Client B)
 */
export function createIsolatedDeviceClient(clientId, options = {}) {
  let memoryData = options.initialData ? structuredClone(options.initialData) : null;
  let lastSyncTime = options.lastSyncTime || null;
  let lastEtag = options.lastEtag || null;

  // Local storage cache for snapshot hash (simulating isolated chrome.storage.local)
  let lastProtectedHash = null;

  // Local wallpaper blob store (simulating isolated IndexedDB)
  const localWallpaperDb = new Map();

  const config = {
    serverUrl: options.serverUrl || 'http://127.0.0.1:0/SpaceNav/',
    username: options.username || 'test-user',
    password: options.password || 'secure-pass',
    autoSync: true,
    historyEnabled: options.historyEnabled !== undefined ? options.historyEnabled : true,
  };

  return {
    id: clientId,
    getData() {
      return structuredClone(memoryData);
    },
    setData(data) {
      memoryData = structuredClone(data);
    },
    getConfig() {
      return structuredClone(config);
    },
    setConfig(patch) {
      Object.assign(config, patch);
    },
    getLastSyncTime() {
      return lastSyncTime;
    },
    getLastEtag() {
      return lastEtag;
    },
    getLastProtectedHash() {
      return lastProtectedHash;
    },
    setLastProtectedHash(hash) {
      lastProtectedHash = hash;
    },
    getFingerprint() {
      return createCanonicalDataFingerprint(memoryData);
    },
    // IndexedDB simulation for wallpapers
    saveLocalWallpaper(hash, bytes) {
      localWallpaperDb.set(hash, Buffer.from(bytes));
    },
    getLocalWallpaper(hash) {
      return localWallpaperDb.get(hash);
    },
    hasLocalWallpaper(hash) {
      return localWallpaperDb.has(hash);
    },

    // Transactional local edit
    transact(updater) {
      const current = memoryData ? structuredClone(memoryData) : model.createInitialData();
      const updated = updater(current);
      memoryData = structuredClone(updated);
      return structuredClone(memoryData);
    },

    // High level actions
    addBookmark(bookmark) {
      return this.transact(cur => {
        const next = model.saveBookmark(cur, bookmark);
        return next;
      });
    },

    renameBookmark(bookmarkId, newName) {
      return this.transact(cur => {
        const bm = cur.bookmarks.find(b => b.id === bookmarkId);
        if (!bm) throw new Error(`Bookmark ${bookmarkId} not found`);
        return model.saveBookmark(cur, {
          ...bm,
          name: newName,
          updatedAt: Date.now(),
        });
      });
    },

    deleteBookmark(bookmarkId) {
      return this.transact(cur => {
        return model.removeBookmark(cur, bookmarkId);
      });
    },

    // Synchronize with WebDAV
    async sync(syncOptions = {}) {
      // In isolated harness, hook historySnapshot's lastProtectedHash getter/setter
      historySnapshot.resetLastProtectedHashCache();
      if (lastProtectedHash) {
        await historySnapshot.setLastProtectedHash(lastProtectedHash);
      }

      const result = await webdav.syncWebDav(config, memoryData, {
        mode: syncOptions.mode || 'auto',
        lastSyncTime: lastSyncTime || undefined,
        lastEtag: lastEtag || undefined,
        protectSnapshot: syncOptions.protectSnapshot !== undefined ? syncOptions.protectSnapshot : config.historyEnabled,
      });

      if (result.status === 'success') {
        if (result.mergedData) {
          memoryData = structuredClone(result.mergedData);
        }
        lastSyncTime = result.timestamp;
        if (result.etag) {
          lastEtag = result.etag;
        }
        lastProtectedHash = await historySnapshot.getLastProtectedHash();
      }

      return result;
    },

    // Historical snapshot operations
    async listSnapshots() {
      return await historySnapshot.listHistorySnapshots(config);
    },

    async restoreSnapshot(snapshotRecord) {
      historySnapshot.resetLastProtectedHashCache();
      if (lastProtectedHash) {
        await historySnapshot.setLastProtectedHash(lastProtectedHash);
      }

      const res = await historySnapshot.executeRestoreSnapshot(
        config,
        memoryData,
        snapshotRecord,
        async (restored) => {
          memoryData = structuredClone(restored);
        },
      );

      lastSyncTime = Date.now();
      lastProtectedHash = await historySnapshot.getLastProtectedHash();
      return res;
    },
  };
}
