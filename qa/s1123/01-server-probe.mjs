import { getBaseUrl, getTestDirUrl, getAuthHeaders, assertSafeUrl } from './auth-helper.mjs';

async function runServerProbe() {
  console.log('=== [S11.2.3] Section III & IV: Server Probe and Directory Isolation ===\n');
  const baseUrl = getBaseUrl();
  const testDirUrl = getTestDirUrl();
  const authHeaders = getAuthHeaders();

  // 1. Parent Directory PROPFIND
  console.log('1. Probing parent directory:', baseUrl);
  assertSafeUrl(baseUrl, 'PROPFIND');
  const parentRes = await fetch(baseUrl, {
    method: 'PROPFIND',
    headers: {
      ...authHeaders,
      'Depth': '1',
    },
  });

  console.log('   Response Status:', parentRes.status, parentRes.statusText);
  if (parentRes.status !== 207) {
    throw new Error(`Failed to access parent directory: HTTP ${parentRes.status} ${parentRes.statusText}`);
  }

  const parentXml = await parentRes.text();
  console.log('   PROPFIND XML Length:', parentXml.length);

  // Extract hrefs from XML response
  const hrefMatches = [...parentXml.matchAll(/<[^:]*:?href>([^<]+)<\/[^:]*:?href>/gi)].map(m => m[1]);
  console.log('   Entries in parent directory:');
  for (const href of hrefMatches) {
    try {
      const decoded = decodeURIComponent(href);
      console.log('     -', decoded);
    } catch {
      console.log('     -', href);
    }
  }

  // 2. Check if test dir exists
  const testDirExists = hrefMatches.some(h => {
    try {
      const dec = decodeURIComponent(h);
      return dec.includes('SpaceNav-Test-S1123');
    } catch {
      return h.includes('SpaceNav-Test-S1123');
    }
  });
  console.log('\n2. Test directory existence check:', testDirExists ? 'ALREADY EXISTS' : 'NOT FOUND');

  // 3. Create test directory if not exists
  if (!testDirExists) {
    console.log('   Creating test directory with MKCOL:', testDirUrl);
    assertSafeUrl(testDirUrl, 'MKCOL');
    const mkcolRes = await fetch(testDirUrl, {
      method: 'MKCOL',
      headers: authHeaders,
    });
    console.log('   MKCOL Response Status:', mkcolRes.status, mkcolRes.statusText);
    if (![201, 200, 204].includes(mkcolRes.status)) {
      throw new Error(`Failed to create test directory: HTTP ${mkcolRes.status} ${mkcolRes.statusText}`);
    }
  } else {
    console.log('   Test directory already present, verifying accessibility...');
    assertSafeUrl(testDirUrl, 'PROPFIND');
    const checkRes = await fetch(testDirUrl, {
      method: 'PROPFIND',
      headers: { ...authHeaders, 'Depth': '0' },
    });
    console.log('   Test directory PROPFIND status:', checkRes.status, checkRes.statusText);
    if (checkRes.status !== 207 && checkRes.status !== 200) {
      throw new Error(`Test directory exists but inaccessible: HTTP ${checkRes.status}`);
    }
  }

  // 4. Server Capabilities & Method Probe on test directory
  console.log('\n3. Probing server methods & headers on test directory...');
  const optionsRes = await fetch(testDirUrl, {
    method: 'OPTIONS',
    headers: authHeaders,
  });
  console.log('   OPTIONS Status:', optionsRes.status, optionsRes.statusText);
  console.log('   DAV header:', optionsRes.headers.get('dav') || '(none)');
  console.log('   Allow header:', optionsRes.headers.get('allow') || '(none)');
  console.log('   Server header:', optionsRes.headers.get('server') || '(none)');

  console.log('\n=== Server Probe & Directory Isolation Initialized Successfully ===\n');
}

runServerProbe().catch(err => {
  console.error('\nProbe Error:', err.message);
  process.exit(1);
});
