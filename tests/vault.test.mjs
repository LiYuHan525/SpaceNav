import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  collectLinkedBookmarkInfo,
  exportVaultToChromeCsv,
  exportVaultToJson,
  generateStrongPassword,
  matchVaultEntriesForBookmark,
  matchVaultEntriesForUrl,
  mergeVaultStates,
  parseChromePasswordsCsv,
} from '../.test-build/vault.js';
import { generateTotpCode, normalizeTotpStorageValue, parseTotpInput } from '../.test-build/totp.js';
import { createSpaceNavServer } from '../.server-build/server/index.js';

test('URL matching strictly isolates subdomains and ports by default while supporting explicit domain mode', () => {
  const entries = [
    {
      id: 'nas-5000',
      title: '群晖 NAS',
      urls: [{ uri: 'http://192.168.1.10:5000', match: 'host' }],
      username: 'admin',
      password: 'nas-password',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'qb-8080',
      title: 'qBittorrent',
      urls: [{ uri: 'http://192.168.1.10:8080', match: 'host' }],
      username: 'qb',
      password: 'qb-password',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'sub-trek',
      title: 'App One',
      urls: [{ uri: 'https://app1.homelab.example:10443', match: 'default' }],
      username: 'app1-user',
      password: 'app1-password',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'sub-nas',
      title: 'Sub NAS',
      urls: [{ uri: 'https://nas.homelab.example:10443', match: 'host' }],
      username: 'nas-user',
      password: 'nas-password',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'gh-domain',
      title: 'GitHub',
      urls: [{ uri: 'https://github.com', match: 'domain' }],
      username: 'octocat',
      password: 'gh-password',
      createdAt: 100,
      updatedAt: 200,
    },
    {
      id: 'gh-pages-a',
      title: 'Site A',
      urls: [{ uri: 'https://alice.github.io', match: 'domain' }],
      username: 'alice',
      password: 'pw-a',
      createdAt: 100,
      updatedAt: 100,
    },
    {
      id: 'subpath-nas',
      title: 'Reverse Proxy NAS',
      urls: [{ uri: 'https://home.example.com/nas', match: 'startsWith' }],
      username: 'proxy-user',
      password: 'proxy-password',
      createdAt: 100,
      updatedAt: 100,
    },
  ];

  // LAN IP + port isolation
  const lan5000 = matchVaultEntriesForUrl(entries, 'http://192.168.1.10:5000/webman/index.cgi');
  assert.deepEqual(lan5000.map(m => m.entry.id), ['nas-5000']);

  const lan8080 = matchVaultEntriesForUrl(entries, 'http://192.168.1.10:8080/');
  assert.deepEqual(lan8080.map(m => m.entry.id), ['qb-8080']);

  // Strict subdomain + port isolation by default ('default' and 'host')
  assert.deepEqual(
    matchVaultEntriesForUrl(entries, 'https://app1.homelab.example:10443/login').map(m => m.entry.id),
    ['sub-trek'],
  );
  assert.deepEqual(
    matchVaultEntriesForUrl(entries, 'https://nas.homelab.example:10443/').map(m => m.entry.id),
    ['sub-nas'],
  );
  // Different port on same subdomain must NOT match
  assert.equal(matchVaultEntriesForUrl(entries, 'https://app1.homelab.example:8443/').length, 0);
  // Unrelated subdomain under same root domain must NOT match
  assert.equal(matchVaultEntriesForUrl(entries, 'https://other.homelab.example:10443/').length, 0);

  // Explicit 'domain' mode allows cross-subdomain eTLD+1 match
  const ghSub = matchVaultEntriesForUrl(entries, 'https://gist.github.com/login');
  assert.deepEqual(ghSub.map(m => m.entry.id), ['gh-domain']);

  // HTTPS -> HTTP downgrade blocked
  const ghHttp = matchVaultEntriesForUrl(entries, 'http://github.com/login');
  assert.equal(ghHttp.length, 0);

  // Public hosting suffix isolation even in domain mode
  const bobPages = matchVaultEntriesForUrl(entries, 'https://bob.github.io/');
  assert.equal(bobPages.length, 0);

  // startsWith reverse proxy subpath
  assert.deepEqual(
    matchVaultEntriesForUrl(entries, 'https://home.example.com/nas/login').map(m => m.entry.id),
    ['subpath-nas'],
  );
  assert.equal(matchVaultEntriesForUrl(entries, 'https://home.example.com/aria2').length, 0);
});

test('bookmark dual-URL linkage automatically pairs LAN and WAN URLs', () => {
  const bookmarks = [
    {
      id: 'bm-nas',
      spaceId: 'work',
      folderId: 'server',
      groupId: null,
      name: '群晖 NAS',
      internalUrl: 'http://192.168.1.10:5000',
      externalUrl: 'https://nas.example.com',
      icon: 'auto',
      color: 'blue',
      order: 0,
      updatedAt: 100,
    },
  ];

  const linked = collectLinkedBookmarkInfo('http://192.168.1.10:5000/login', bookmarks);
  assert.equal(linked.bookmarkId, 'bm-nas');
  assert.equal(linked.extraRules.length, 2);

  const entry = {
    id: 'v-nas',
    title: linked.bookmarkName,
    urls: linked.extraRules,
    username: 'admin',
    password: 'secret',
    bookmarkId: linked.bookmarkId,
    createdAt: 100,
    updatedAt: 100,
  };

  assert.equal(matchVaultEntriesForUrl([entry], 'https://nas.example.com/').length, 1);
  assert.equal(matchVaultEntriesForBookmark([entry], bookmarks[0]).length, 1);
});

test('mergeVaultStates archives conflicted passwords into passwordHistory and respects tombstones', () => {
  const base = {
    version: 1,
    updatedAt: 1000,
    entries: [
      {
        id: 'e1',
        title: 'GitHub',
        urls: [{ uri: 'https://github.com', match: 'default' }],
        username: 'dev',
        password: 'password-device-A',
        createdAt: 500,
        updatedAt: 1000,
      },
      {
        id: 'e2',
        title: 'Old Site',
        urls: [{ uri: 'https://old.example.com', match: 'default' }],
        username: 'u',
        password: 'p',
        createdAt: 500,
        updatedAt: 900,
      },
    ],
    tombstones: [],
  };

  const incoming = {
    version: 1,
    updatedAt: 2000,
    entries: [
      {
        id: 'e1',
        title: 'GitHub',
        urls: [{ uri: 'https://github.com', match: 'default' }],
        username: 'dev',
        password: 'password-device-B',
        createdAt: 500,
        updatedAt: 2000,
      },
    ],
    tombstones: [{ id: 'e2', deletedAt: 1500 }],
  };

  const { state, conflicts } = mergeVaultStates(base, incoming, 2500);
  assert.deepEqual(conflicts, ['e1']);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].password, 'password-device-B');
  assert.equal(state.entries[0].passwordHistory?.length, 1);
  assert.equal(state.entries[0].passwordHistory?.[0].password, 'password-device-A');
  assert.equal(state.entries[0].passwordHistory?.[0].reason, 'conflict');
  assert.equal(state.tombstones.length, 1);
  assert.equal(state.tombstones[0].id, 'e2');
});

test('parseChromePasswordsCsv and generateStrongPassword work cleanly', () => {
  const csv = 'name,url,username,password,note\nGitHub,https://github.com/login,me@test.com,"P@ss,word!",main account\nNAS,http://192.168.1.5:5000,admin,123456,\n';
  const parsed = parseChromePasswordsCsv(csv, 1000);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].password, 'P@ss,word!');
  assert.equal(parsed[0].notes, 'main account');
  assert.equal(parsed[1].urls[0].match, 'host');

  const pw = generateStrongPassword({ length: 20 });
  assert.equal(pw.length, 20);

  // Round-trip CSV export -> parse & JSON export check
  const exportedCsv = exportVaultToChromeCsv(parsed);
  const reImported = parseChromePasswordsCsv(exportedCsv, 2000);
  assert.equal(reImported.length, 2);
  assert.equal(reImported[0].password, 'P@ss,word!');
  assert.equal(reImported[0].username, 'me@test.com');

  const exportedJson = JSON.parse(exportVaultToJson(parsed, 3000));
  assert.equal(exportedJson.app, 'SpaceNav Vault');
  assert.equal(exportedJson.count, 2);
  assert.equal(exportedJson.entries[1].title, 'NAS');
});

test('RFC 6238 TOTP generator matches official SHA-1 and SHA-256 test vectors and parses otpauth URIs', () => {
  // RFC 6238 Appendix B test secret ASCII "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
  const rfcSha1Base32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  // At T = 59s (8-digit RFC vector: 94287082 -> 6-digit: 287082)
  const t59_6 = generateTotpCode(rfcSha1Base32, 59 * 1000);
  assert.equal(t59_6?.code, '287082');
  assert.equal(t59_6?.formatted, '287 082');
  assert.equal(t59_6?.remainingSeconds, 1);

  const t59_8 = generateTotpCode(`otpauth://totp/RFC:test?secret=${rfcSha1Base32}&digits=8&period=30&algorithm=SHA1`, 59 * 1000);
  assert.equal(t59_8?.code, '94287082');

  // At T = 1111111109s (8-digit SHA1 RFC vector: 07081804 -> 6-digit: 081804)
  const t111 = generateTotpCode(rfcSha1Base32, 1111111109 * 1000);
  assert.equal(t111?.code, '081804');

  // RFC 6238 SHA-256 secret ASCII "12345678901234567890123456789012" -> Base32:
  const rfcSha256Base32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
  // At T = 59s (8-digit SHA256 RFC vector: 46119246)
  const t59_sha256 = generateTotpCode(`otpauth://totp/RFC:sha256?secret=${rfcSha256Base32}&digits=8&period=30&algorithm=SHA256`, 59 * 1000);
  assert.equal(t59_sha256?.code, '46119246');

  // Normalization & invalid input handling
  assert.equal(normalizeTotpStorageValue('jbsw y3dp-ehpk 3pxp'), 'JBSWY3DPEHPK3PXP');
  assert.equal(parseTotpInput('not-valid-base32-!@#'), null);
});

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
    const bodyBuf = init.body !== undefined && init.body !== null ? Buffer.from(String(init.body), 'utf8') : Buffer.alloc(0);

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

test('server /api/vault encrypts vault at rest with AES-256-GCM and handles concurrent conflicts and sync', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spacenav-vault-test-'));
  const server = await createSpaceNavServer({ dataDir: tmpDir });
  const baseUrl = 'http://spacenav.local';
  const serverFetch = createInProcessFetch(server, baseUrl);

  try {
    // 1. Register user
    const regRes = await serverFetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tester', password: 'test-password-123' }),
    });
    assert.equal(regRes.status, 200);
    const { token, user } = await regRes.json();
    assert.ok(token);
    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 2. Create entry via POST /api/vault/entries
    const secretPw = 'UltraSecret!VaultPw#99';
    const createRes = await serverFetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Demo Site',
        urls: [{ uri: 'https://demo.example.com', match: 'default' }],
        username: 'tester@demo.com',
        password: secretPw,
      }),
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.equal(created.entry.password, secretPw);
    const entryId = created.entry.id;
    const firstUpdatedAt = created.entry.updatedAt;

    // 3. Verify encrypted-at-rest on disk (NO plaintext password in file!)
    const encFile = path.join(tmpDir, 'users', user.id, 'spacenav-vault.enc.json');
    const diskText = await fs.readFile(encFile, 'utf8');
    assert.equal(diskText.includes(secretPw), false);
    const envelope = JSON.parse(diskText);
    assert.equal(envelope.algorithm, 'aes-256-gcm');

    // 4. GET /api/vault/entries + 304 ETag check
    const listRes1 = await serverFetch(`${baseUrl}/api/vault/entries`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(listRes1.status, 200);
    const etag = listRes1.headers.get('etag');
    assert.ok(etag);
    const listRes304 = await serverFetch(`${baseUrl}/api/vault/entries`, {
      headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag },
    });
    assert.equal(listRes304.status, 304);

    // 5. Simulate concurrent edit: Device A updates normally, then Device B updates with stale baseUpdatedAt
    const updateARes = await serverFetch(`${baseUrl}/api/vault/entries/${encodeURIComponent(entryId)}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        entry: { ...created.entry, password: 'DeviceA-NewPassword' },
        baseUpdatedAt: firstUpdatedAt,
      }),
    });
    assert.equal(updateARes.status, 200);

    const updateBRes = await serverFetch(`${baseUrl}/api/vault/entries/${encodeURIComponent(entryId)}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        entry: { ...created.entry, password: 'DeviceB-ConflictPassword' },
        baseUpdatedAt: firstUpdatedAt, // Stale!
      }),
    });
    assert.equal(updateBRes.status, 200);
    const updateBJson = await updateBRes.json();
    assert.equal(updateBJson.conflictArchived, true);
    assert.equal(updateBJson.entry.password, 'DeviceB-ConflictPassword');
    assert.ok(
      updateBJson.entry.passwordHistory.some(h => h.password === 'DeviceA-NewPassword' && h.reason === 'conflict'),
    );

    // 6. Batch sync adds an offline entry and deletes nothing
    const syncRes = await serverFetch(`${baseUrl}/api/vault/sync`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        entries: [
          {
            id: 'offline-entry-1',
            title: 'Offline NAS',
            urls: [{ uri: 'http://192.168.1.99:5000', match: 'host' }],
            username: 'root',
            password: 'offline-password',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
        tombstones: [],
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.entries.length, 2);

    // 7. Delete entry creates tombstone
    const delRes = await serverFetch(`${baseUrl}/api/vault/entries/offline-entry-1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);
    const afterDel = await (await serverFetch(`${baseUrl}/api/vault/entries`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.equal(afterDel.entries.length, 1);
    assert.equal(afterDel.tombstones.some(t => t.id === 'offline-entry-1'), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
