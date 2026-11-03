import { getCredentials, getBaseUrl } from '../s1123/auth-helper.mjs';

const { user, pass } = getCredentials();
const baseUrl = getBaseUrl();
const token = Buffer.from(`${user}:${pass}`).toString('base64');
const testDir = `${baseUrl}SpaceNav-S192-Test/`;
const testFile = `${testDir}probe-ifmatch.json`;

async function probe() {
  console.log('[PROBE] Creating isolated test directory:', testDir.replace(/\/\/[^@]+@/, '//***:***@'));
  const mkcolRes = await fetch(testDir, {
    method: 'MKCOL',
    headers: { Authorization: `Basic ${token}` },
  });
  console.log('[PROBE] MKCOL Status:', mkcolRes.status);

  // 1. Initial PUT
  const put1 = await fetch(testFile, {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ version: 1, message: 'initial-write' }),
  });
  const etag1 = put1.headers.get('ETag');
  console.log('[PROBE] PUT 1 Status:', put1.status, 'ETag returned by PUT:', etag1);

  // 2. GET ETag
  const get1 = await fetch(testFile, {
    method: 'GET',
    headers: { Authorization: `Basic ${token}` },
  });
  const realEtag = get1.headers.get('ETag');
  console.log('[PROBE] GET 1 Status:', get1.status, 'ETag returned by GET:', realEtag);

  // 3. PUT with STALE / MISMATCHED If-Match header
  console.log('[PROBE] Attempting PUT with mismatched If-Match: "stale-etag-9999"');
  const put2 = await fetch(testFile, {
    method: 'PUT',
    headers: {
      Authorization: `Basic ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
      'If-Match': '"stale-etag-9999"',
    },
    body: JSON.stringify({ version: 2, message: 'overwritten-despite-stale-etag' }),
  });
  console.log('[PROBE] PUT with stale If-Match Status:', put2.status, put2.statusText);

  // 4. Check if overwritten
  const get2 = await fetch(testFile, {
    method: 'GET',
    headers: { Authorization: `Basic ${token}` },
  });
  const body2 = await get2.json();
  console.log('[PROBE] Content after stale PUT:', body2);

  // 5. Clean up probe file and dir
  console.log('[PROBE] Cleaning up test file and directory...');
  await fetch(testFile, { method: 'DELETE', headers: { Authorization: `Basic ${token}` } });
  await fetch(testDir, { method: 'DELETE', headers: { Authorization: `Basic ${token}` } });
  console.log('[PROBE] Cleanup completed successfully.');

  return {
    putWithStaleIfMatchStatus: put2.status,
    alistIgnoresIfMatch: put2.status >= 200 && put2.status < 300,
    etagOnGet: realEtag,
    etagOnPut: etag1,
  };
}

probe().then(r => console.log('[PROBE RESULT]', JSON.stringify(r))).catch(console.error);
