import { getTestDirUrl, getAuthHeaders, assertSafeUrl } from './auth-helper.mjs';

async function runProtocolTests() {
  console.log('=== [S11.2.3] Section V: Real HTTP / WebDAV Protocol Tests ===\n');
  const testDirUrl = getTestDirUrl();
  const authHeaders = getAuthHeaders();

  const results = {
    case1_basic: null,
    case2_etag: null,
    case3_ifMatch: null,
    case4_ifNoneMatch: null,
    case5_concurrentPut: null,
    case6_etagReliability: null,
  };

  // --------------------------------------------------------------------------
  // Case 1: Basic Access (PROPFIND, MKCOL, PUT, GET, HEAD, DELETE)
  // --------------------------------------------------------------------------
  console.log('--- Case 1: Basic Access Protocol Methods ---');
  const file1Url = `${testDirUrl}test-basic.txt`;
  const subfolderUrl = `${testDirUrl}test-subfolder/`;
  assertSafeUrl(file1Url, 'PUT');
  assertSafeUrl(subfolderUrl, 'MKCOL');

  // 1. PUT
  const putRes = await fetch(file1Url, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'SpaceNav Protocol Test Basic Content',
  });
  console.log('  1. PUT test-basic.txt:', putRes.status, putRes.statusText);

  // 2. GET
  const getRes = await fetch(file1Url, {
    method: 'GET',
    headers: authHeaders,
  });
  const getText = await getRes.text();
  console.log('  2. GET test-basic.txt:', getRes.status, getRes.statusText, `[Length: ${getText.length}]`);

  // 3. HEAD
  const headRes = await fetch(file1Url, {
    method: 'HEAD',
    headers: authHeaders,
  });
  console.log('  3. HEAD test-basic.txt:', headRes.status, headRes.statusText, `[Content-Length: ${headRes.headers.get('content-length')}]`);

  // 4. PROPFIND
  const propfindRes = await fetch(file1Url, {
    method: 'PROPFIND',
    headers: { ...authHeaders, 'Depth': '0' },
  });
  console.log('  4. PROPFIND test-basic.txt:', propfindRes.status, propfindRes.statusText);

  // 5. MKCOL
  const mkcolRes = await fetch(subfolderUrl, {
    method: 'MKCOL',
    headers: authHeaders,
  });
  console.log('  5. MKCOL test-subfolder/:', mkcolRes.status, mkcolRes.statusText);

  // 6. DELETE subfolder
  assertSafeUrl(subfolderUrl, 'DELETE');
  const delFolderRes = await fetch(subfolderUrl, {
    method: 'DELETE',
    headers: authHeaders,
  });
  console.log('  6. DELETE test-subfolder/:', delFolderRes.status, delFolderRes.statusText);

  // 7. DELETE file
  assertSafeUrl(file1Url, 'DELETE');
  const delFileRes = await fetch(file1Url, {
    method: 'DELETE',
    headers: authHeaders,
  });
  console.log('  7. DELETE test-basic.txt:', delFileRes.status, delFileRes.statusText);

  results.case1_basic = {
    put: putRes.status,
    get: getRes.status,
    head: headRes.status,
    propfind: propfindRes.status,
    mkcol: mkcolRes.status,
    deleteFolder: delFolderRes.status,
    deleteFile: delFileRes.status,
    pass: [200, 201, 204].includes(putRes.status) && getRes.status === 200 && headRes.status === 200 && [200, 207].includes(propfindRes.status) && [200, 201, 204].includes(mkcolRes.status) && [200, 204].includes(delFolderRes.status) && [200, 204].includes(delFileRes.status),
  };
  console.log('  -> Case 1 Result:', results.case1_basic.pass ? 'PASS' : 'FAIL', '\n');

  // --------------------------------------------------------------------------
  // Case 2: ETag (Presence & Update on modification)
  // --------------------------------------------------------------------------
  console.log('--- Case 2: ETag Generation and Mutation ---');
  const etagFileUrl = `${testDirUrl}test-etag.txt`;
  assertSafeUrl(etagFileUrl, 'PUT');

  // Upload A
  await fetch(etagFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'ETag Test Version 1',
  });

  const getEtag1Res = await fetch(etagFileUrl, { method: 'GET', headers: authHeaders });
  const etag1 = getEtag1Res.headers.get('etag');
  console.log('  Version 1 GET ETag:', etag1);

  // Upload B
  await fetch(etagFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'ETag Test Version 2 (Modified Content with Different Bytes)',
  });

  const getEtag2Res = await fetch(etagFileUrl, { method: 'GET', headers: authHeaders });
  const etag2 = getEtag2Res.headers.get('etag');
  console.log('  Version 2 GET ETag:', etag2);

  const etagChanged = !!(etag1 && etag2 && etag1 !== etag2);
  results.case2_etag = {
    etag1,
    etag2,
    etagPresent: !!etag1 && !!etag2,
    etagChanged,
    pass: etagChanged,
  };
  console.log('  -> ETag Present:', !!etag1, '| ETag Changed on Update:', etagChanged);
  console.log('  -> Case 2 Result:', results.case2_etag.pass ? 'PASS' : 'FAIL', '\n');

  // --------------------------------------------------------------------------
  // Case 3: If-Match (Stale ETag rejection -> HTTP 412)
  // --------------------------------------------------------------------------
  console.log('--- Case 3: If-Match Conditional Write & Stale Rejection ---');
  const ifMatchFileUrl = `${testDirUrl}test-ifmatch.txt`;
  assertSafeUrl(ifMatchFileUrl, 'PUT');

  // Upload Version A
  await fetch(ifMatchFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'Content Version A',
  });

  const resA = await fetch(ifMatchFileUrl, { method: 'GET', headers: authHeaders });
  const etagA = resA.headers.get('etag');
  console.log('  Version A uploaded, ETag A:', etagA);

  // Upload Version B (updates the resource)
  await fetch(ifMatchFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'Content Version B',
  });

  const resB = await fetch(ifMatchFileUrl, { method: 'GET', headers: authHeaders });
  const etagB = resB.headers.get('etag');
  console.log('  Version B uploaded, ETag B:', etagB);

  // Attempt to write Version C using stale ETag A
  console.log('  Attempting to PUT Version C with stale If-Match: ETag A...');
  const stalePutRes = await fetch(ifMatchFileUrl, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'text/plain',
      'If-Match': etagA || '"dummy-stale-etag"',
    },
    body: 'Content Version C - Unauthorized Stale Overwrite Attempt',
  });

  console.log('  Stale PUT status:', stalePutRes.status, stalePutRes.statusText);

  // Verify what content is actually on the server
  const verifyRes = await fetch(ifMatchFileUrl, { method: 'GET', headers: authHeaders });
  const currentContent = await verifyRes.text();
  console.log('  Current content on server:', JSON.stringify(currentContent));

  const ifMatchRespected = stalePutRes.status === 412;
  const contentProtected = currentContent === 'Content Version B';

  results.case3_ifMatch = {
    stalePutStatus: stalePutRes.status,
    ifMatchRespected,
    contentProtected,
    pass: ifMatchRespected && contentProtected,
  };
  console.log('  -> HTTP 412 Returned:', ifMatchRespected, '| Version B Protected:', contentProtected);
  console.log('  -> Case 3 Result:', results.case3_ifMatch.pass ? 'PASS' : 'FAIL (CRITICAL CONCURRENCY RISK)', '\n');

  // --------------------------------------------------------------------------
  // Case 4: If-None-Match: * (Prevent overwrite on existing file)
  // --------------------------------------------------------------------------
  console.log('--- Case 4: If-None-Match: * (Collision Protection) ---');
  const ifNoneMatchFileUrl = `${testDirUrl}test-ifnonematch.txt`;
  assertSafeUrl(ifNoneMatchFileUrl, 'PUT');

  // Initial creation
  await fetch(ifNoneMatchFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'text/plain' },
    body: 'Original Existing Content',
  });

  // Attempt creation with If-None-Match: * on existing file
  console.log('  Attempting PUT with If-None-Match: * on existing file...');
  const collisionPutRes = await fetch(ifNoneMatchFileUrl, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'text/plain',
      'If-None-Match': '*',
    },
    body: 'Overwriting Content Attempt',
  });
  console.log('  Collision PUT status:', collisionPutRes.status, collisionPutRes.statusText);

  const verifyCollisionRes = await fetch(ifNoneMatchFileUrl, { method: 'GET', headers: authHeaders });
  const finalCollisionContent = await verifyCollisionRes.text();
  console.log('  Final content on server:', JSON.stringify(finalCollisionContent));

  const ifNoneMatchRespected = [412, 409, 422].includes(collisionPutRes.status);
  const originalKept = finalCollisionContent === 'Original Existing Content';
  results.case4_ifNoneMatch = {
    status: collisionPutRes.status,
    ifNoneMatchRespected,
    originalKept,
    pass: ifNoneMatchRespected && originalKept,
  };
  console.log('  -> If-None-Match Respected:', ifNoneMatchRespected, '| Original Kept:', originalKept);
  console.log('  -> Case 4 Result:', results.case4_ifNoneMatch.pass ? 'PASS' : 'FAIL (Server does not enforce If-None-Match)', '\n');

  // --------------------------------------------------------------------------
  // Case 5: Simulated Simultaneous PUT (Client A vs Client B Race)
  // --------------------------------------------------------------------------
  console.log('--- Case 5: Simulated Simultaneous PUT (A & B Race) ---');
  const raceFileUrl = `${testDirUrl}test-concurrent.json`;
  assertSafeUrl(raceFileUrl, 'PUT');

  // Setup Base Version
  await fetch(raceFileUrl, {
    method: 'PUT',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 1, author: 'init' }),
  });

  // Both A and B read initial state and ETag
  const getInitA = await fetch(raceFileUrl, { method: 'GET', headers: authHeaders });
  const etagInitA = getInitA.headers.get('etag');

  const getInitB = await fetch(raceFileUrl, { method: 'GET', headers: authHeaders });
  const etagInitB = getInitB.headers.get('etag');

  console.log('  Client A fetched ETag:', etagInitA);
  console.log('  Client B fetched ETag:', etagInitB);

  // Client A modifies and pushes first
  const putA = await fetch(raceFileUrl, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
      ...(etagInitA ? { 'If-Match': etagInitA } : {}),
    },
    body: JSON.stringify({ version: 2, author: 'Client A' }),
  });
  console.log('  Client A PUT status:', putA.status, putA.statusText);

  // Client B now attempts to push with stale etagInitB
  const putB = await fetch(raceFileUrl, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
      ...(etagInitB ? { 'If-Match': etagInitB } : {}),
    },
    body: JSON.stringify({ version: 2, author: 'Client B' }),
  });
  console.log('  Client B PUT status (expected 412):', putB.status, putB.statusText);

  // Verify final content
  const finalRaceRes = await fetch(raceFileUrl, { method: 'GET', headers: authHeaders });
  const finalRaceBody = await finalRaceRes.json();
  console.log('  Final stored resource:', finalRaceBody);

  const clientBRejected = putB.status === 412;
  const clientAPreserved = finalRaceBody.author === 'Client A';
  results.case5_concurrentPut = {
    clientAStatus: putA.status,
    clientBStatus: putB.status,
    clientBRejected,
    clientAPreserved,
    finalAuthor: finalRaceBody.author,
    pass: clientBRejected && clientAPreserved,
  };
  console.log('  -> Case 5 Result:', results.case5_concurrentPut.pass ? 'PASS' : 'FAIL', '\n');

  // --------------------------------------------------------------------------
  // Case 6: ETag Reliability Assessment
  // --------------------------------------------------------------------------
  console.log('--- Case 6: ETag Reliability Assessment ---');
  const reliable = results.case2_etag.pass && results.case3_ifMatch.pass && results.case5_concurrentPut.pass;
  results.case6_etagReliability = {
    reliable,
    summary: reliable
      ? 'The WebDAV server provides reliable ETags and enforces If-Match conditional requests. Remote multi-device concurrency control is active.'
      : 'WARNING: The server DOES NOT properly enforce ETag or If-Match conditions. Concurrent overwrites CANNOT be prevented at server level.',
  };
  console.log('  Reliability:', reliable ? 'RELIABLE (PASS)' : 'UNRELIABLE (FAIL)');
  console.log('  Summary:', results.case6_etagReliability.summary);
  console.log('\n=== Protocol Testing Completed ===\n');

  return results;
}

runProtocolTests().catch(err => {
  console.error('\nProtocol Test Fatal Error:', err.message);
  process.exit(1);
});
