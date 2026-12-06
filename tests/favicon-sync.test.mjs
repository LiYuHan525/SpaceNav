import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createSpaceNavServer } from '../.server-build/server/index.js';

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function createInProcessFetch(server, baseUrl = 'http://spacenav.local') {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const parsed = new URL(rawUrl, baseUrl);
    const method = (init.method || 'GET').toUpperCase();
    const headers = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers ? Array.from(init.headers.entries()) : Object.entries(init.headers);
      for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
    }
    const bodyBuf =
      init.body === undefined || init.body === null
        ? Buffer.alloc(0)
        : Buffer.isBuffer(init.body)
          ? init.body
          : Buffer.from(String(init.body), 'utf8');

    const req = new http.IncomingMessage(null);
    req.url = parsed.pathname + parsed.search;
    req.method = method;
    req.headers = headers;
    if (bodyBuf.length > 0) req.push(bodyBuf);
    req.push(null);

    const res = new http.ServerResponse(req);
    const bodyChunks = [];
    const capturedHeaders = {};
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      capturedHeaders[name.toLowerCase()] = value;
      return origSetHeader(name, value);
    };
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (statusCode, ...rest) => {
      const hdrs = typeof rest[0] === 'object' && rest[0] !== null ? rest[0] : (typeof rest[1] === 'object' && rest[1] !== null ? rest[1] : null);
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) capturedHeaders[k.toLowerCase()] = v;
      }
      return origWriteHead(statusCode, ...rest);
    };
    let finished = false;
    let resolveFinish;
    const finishPromise = new Promise(resolve => { resolveFinish = resolve; });
    res.write = (chunk, encoding, cb) => {
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
      if (chunk) bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      if (!finished) { finished = true; resolveFinish(); }
      return res;
    };
    server.emit('request', req, res);
    await finishPromise;
    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(capturedHeaders)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) { for (const item of v) responseHeaders.append(k, String(item)); }
      else responseHeaders.set(k, String(v));
    }
    const nullBody = res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD';
    return new Response(nullBody ? null : Buffer.concat(bodyChunks), { status: res.statusCode, headers: responseHeaders });
  };
}

test('POST /api/favicon stores client-uploaded LAN favicons and serves them via GET /api/favicon', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-favicon-test-'));
  const server = await createSpaceNavServer({ dataDir: tmpDir });
  const baseUrl = 'http://spacenav.local';
  const serverFetch = createInProcessFetch(server, baseUrl);

  try {
    const regRes = await serverFetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    assert.equal(regRes.status, 200);
    const { token } = await regRes.json();

    // 1. Upload a LAN favicon via JSON POST /api/favicon
    const lanUrl = 'http://192.168.1.10:5000/webman/index.cgi';
    const uploadRes = await serverFetch(`${baseUrl}/api/favicon`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: lanUrl,
        mime: 'image/png',
        dataBase64: TINY_PNG.toString('base64'),
      }),
    });
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.ok, true);
    assert.equal(uploadJson.origin, 'http://192.168.1.10:5000');
    assert.equal(uploadJson.mime, 'image/png');

    // 2. Fetch via GET /api/favicon for another path on the same LAN origin -> hits synced cache immediately!
    const getRes = await serverFetch(
      `${baseUrl}/api/favicon?url=${encodeURIComponent('http://192.168.1.10:5000/dashboard')}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('content-type'), 'image/png');
    const returnedBuf = Buffer.from(await getRes.arrayBuffer());
    assert.equal(returnedBuf.equals(TINY_PNG), true);

    // 3. Reject disguised HTML error page uploaded as image
    const badRes = await serverFetch(`${baseUrl}/api/favicon`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url: 'https://bad.example.com',
        mime: 'image/png',
        dataBase64: Buffer.from('<!doctype html><html>404</html>', 'utf8').toString('base64'),
      }),
    });
    assert.notEqual(badRes.status, 200);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
