import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createSpaceNavServer } from '../.server-build/server/index.js';
import {
  checkForExtensionUpdate,
  compareSemver,
  dismissUpdateVersion,
  getDismissedUpdateVersion,
  isNewerVersion,
  shouldShowUpdateBadge,
  UPDATE_CHECK_TTL_MS,
} from '../.test-build/extensionUpdate.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

function createInProcessFetch(server, baseUrl = 'http://spacenav.local') {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const parsed = new URL(rawUrl, baseUrl);
    const method = (init.method || 'GET').toUpperCase();
    const headers = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers
        ? Array.from(init.headers.entries())
        : Object.entries(init.headers);
      for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
    }
    const bodyBuf = init.body === undefined || init.body === null
      ? Buffer.alloc(0)
      : Buffer.isBuffer(init.body)
        ? init.body
        : Buffer.from(String(init.body), 'utf8');

    const socket = new net.Socket();
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = `${parsed.pathname}${parsed.search}`;
    req.headers = { host: parsed.host, ...headers };
    const stream = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []);
    req.on = stream.on.bind(stream);
    req.once = stream.once.bind(stream);
    req.resume = stream.resume.bind(stream);

    const res = new http.ServerResponse(req);
    const chunks = [];
    const capturedHeaders = {};
    res.setHeader = (name, value) => {
      capturedHeaders[name.toLowerCase()] = value;
      return res;
    };
    res.writeHead = (code, reasonOrHeaders, maybeHeaders) => {
      res.statusCode = code;
      const hdrs = typeof reasonOrHeaders === 'object' ? reasonOrHeaders : maybeHeaders;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) capturedHeaders[k.toLowerCase()] = v;
      }
      return res;
    };
    res.write = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return true;
    };
    let resolveFinish;
    const finishPromise = new Promise(r => { resolveFinish = r; });
    res.end = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      resolveFinish();
      return res;
    };

    server.emit('request', req, res);
    await finishPromise;

    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(capturedHeaders)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach(item => responseHeaders.append(k, String(item)));
      else responseHeaders.set(k, String(v));
    }
    const body = Buffer.concat(chunks);
    const nullBody = res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD';
    return new Response(nullBody ? null : body, { status: res.statusCode, headers: responseHeaders });
  };
}

async function startTempServer({ manifestVersion = '1.0.9' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-ext-update-'));
  const dataDir = path.join(root, 'data');
  const distDir = path.join(root, 'dist');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });
  if (manifestVersion) {
    await fs.writeFile(
      path.join(distDir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'SpaceNav', version: manifestVersion }),
      'utf8',
    );
  }
  const server = await createSpaceNavServer({ dataDir, distDir });
  const baseUrl = 'http://spacenav.local';
  const prevFetch = globalThis.fetch;
  globalThis.fetch = createInProcessFetch(server, baseUrl);
  return {
    srv: { baseUrl },
    root,
    distDir,
    async close() {
      globalThis.fetch = prevFetch;
      server.close();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

test('compareSemver and isNewerVersion handle standard, multi-digit, v-prefixed, and invalid versions', () => {
  assert.equal(compareSemver('1.0.7', '1.0.6'), 1);
  assert.equal(compareSemver('1.10.0', '1.2.9'), 1);
  assert.equal(compareSemver('v2.0.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.6', '1.0.6'), 0);
  assert.equal(compareSemver('1.0.5', '1.0.6'), -1);
  assert.equal(compareSemver('1.0', '1.0.0'), 0);

  assert.equal(isNewerVersion('1.0.7', '1.0.6'), true);
  assert.equal(isNewerVersion('1.0.6', '1.0.6'), false);
  assert.equal(isNewerVersion('1.0.5', '1.0.6'), false);
  assert.equal(isNewerVersion(null, '1.0.6'), false);
  assert.equal(isNewerVersion('1.0.7', null), false);
});

test('dismissUpdateVersion hides dismissed version but re-shows when an even newer version arrives', () => {
  const store = createMemoryStorage();
  assert.equal(getDismissedUpdateVersion(store), null);
  assert.equal(shouldShowUpdateBadge({ hasUpdate: true, latestVersion: '1.0.7' }, null), true);

  dismissUpdateVersion('1.0.7', store);
  assert.equal(getDismissedUpdateVersion(store), '1.0.7');
  assert.equal(shouldShowUpdateBadge({ hasUpdate: true, latestVersion: '1.0.7' }, getDismissedUpdateVersion(store)), false);
  assert.equal(shouldShowUpdateBadge({ hasUpdate: true, latestVersion: '1.0.8' }, getDismissedUpdateVersion(store)), true);
  assert.equal(shouldShowUpdateBadge({ hasUpdate: false, latestVersion: '1.0.8' }, null), false);
});

test('GET /api/extension/version enforces auth, reports built version, and checkForExtensionUpdate caches within TTL', async () => {
  const ctx = await startTempServer({ manifestVersion: '1.0.9' });
  try {
    // 1. Unauthenticated request returns 401
    const unauth = await fetch(`${ctx.srv.baseUrl}/api/extension/version`);
    assert.equal(unauth.status, 401);

    // 2. Register admin user and obtain bearer token
    const regRes = await fetch(`${ctx.srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'secret-password' }),
    });
    assert.equal(regRes.status, 200);
    const { token } = await regRes.json();
    assert.ok(token);

    // 3. First check hits server and detects update (1.0.9 > 1.0.6)
    const store = createMemoryStorage();
    const t0 = 1_700_000_000_000;
    const first = await checkForExtensionUpdate({
      serverUrl: ctx.srv.baseUrl,
      token,
      currentVersion: '1.0.6',
      now: t0,
      storage: store,
    });
    assert.equal(first.available, true);
    assert.equal(first.latestVersion, '1.0.9');
    assert.equal(first.filename, 'spacenav-extension-v1.0.9.zip');
    assert.equal(first.hasUpdate, true);

    // 4. Bump server manifest to 1.0.10: within TTL, non-forced check returns cached 1.0.9
    await fs.writeFile(
      path.join(ctx.distDir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'SpaceNav', version: '1.0.10' }),
      'utf8',
    );
    const cached = await checkForExtensionUpdate({
      serverUrl: ctx.srv.baseUrl,
      token,
      currentVersion: '1.0.6',
      now: t0 + 1000,
      storage: store,
    });
    assert.equal(cached.latestVersion, '1.0.9');

    // 5. Force check (or after TTL expires) picks up 1.0.10 immediately
    const forced = await checkForExtensionUpdate({
      serverUrl: ctx.srv.baseUrl,
      token,
      currentVersion: '1.0.10',
      force: true,
      now: t0 + 2000,
      storage: store,
    });
    assert.equal(forced.latestVersion, '1.0.10');
    assert.equal(forced.hasUpdate, false);

    // 6. After TTL expires, non-forced check re-fetches
    await fs.writeFile(
      path.join(ctx.distDir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'SpaceNav', version: '1.1.0' }),
      'utf8',
    );
    const expired = await checkForExtensionUpdate({
      serverUrl: ctx.srv.baseUrl,
      token,
      currentVersion: '1.0.10',
      now: t0 + UPDATE_CHECK_TTL_MS + 5000,
      storage: store,
    });
    assert.equal(expired.latestVersion, '1.1.0');
    assert.equal(expired.hasUpdate, true);
  } finally {
    await ctx.close();
  }
});

test('GET /api/extension/version reports available:false when dist/manifest.json is missing', async () => {
  const ctx = await startTempServer({ manifestVersion: null });
  try {
    const regRes = await fetch(`${ctx.srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'secret-password' }),
    });
    const { token } = await regRes.json();

    const state = await checkForExtensionUpdate({
      serverUrl: ctx.srv.baseUrl,
      token,
      currentVersion: '1.0.6',
      force: true,
      storage: createMemoryStorage(),
    });
    assert.equal(state.available, false);
    assert.equal(state.latestVersion, null);
    assert.equal(state.hasUpdate, false);
  } finally {
    await ctx.close();
  }
});
