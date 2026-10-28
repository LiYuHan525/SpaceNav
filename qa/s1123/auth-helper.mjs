import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(__dirname, '../../.env.test.local');

function loadCredentials() {
  let user = process.env.SPACENAV_WEBDAV_USER;
  let pass = process.env.SPACENAV_WEBDAV_PASS;

  if ((!user || !pass) && existsSync(envFile)) {
    const content = readFileSync(envFile, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx !== -1) {
        const k = trimmed.slice(0, idx).trim();
        const v = trimmed.slice(idx + 1).trim();
        if (k === 'SPACENAV_WEBDAV_USER') user = v;
        if (k === 'SPACENAV_WEBDAV_PASS') pass = v;
      }
    }
  }

  if (!user || !pass) {
    throw new Error('WebDAV credentials not found in environment or .env.test.local');
  }

  return { user, pass };
}

const BASE_URL = 'http://192.168.50.250:5244/dav/%E6%9C%AC%E5%9C%B0/%E5%90%8C%E6%AD%A5/';
const TEST_DIR_NAME = 'SpaceNav-Test-S1123';
const TEST_DIR_URL = `${BASE_URL}${TEST_DIR_NAME}/`;

export function getBaseUrl() {
  return BASE_URL;
}

export function getTestDirUrl() {
  return TEST_DIR_URL;
}

export function getTestDirName() {
  return TEST_DIR_NAME;
}

export function getCredentials() {
  return loadCredentials();
}

export function getAuthHeaders() {
  const { user, pass } = loadCredentials();
  const token = Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
  return {
    Authorization: `Basic ${token}`,
  };
}

/**
 * Validates that an operation URL never escapes the allowed boundaries.
 * For mutating operations (MKCOL, PUT, DELETE), the URL MUST be inside TEST_DIR_URL
 * (except MKCOL for creating TEST_DIR_URL itself).
 */
export function assertSafeUrl(url, method = 'GET') {
  const normalized = String(url);
  if (!normalized.startsWith(BASE_URL)) {
    throw new Error(`[SAFETY VIOLATION] URL outside parent boundary: ${normalized}`);
  }

  const isMutating = ['PUT', 'DELETE', 'MKCOL', 'MOVE', 'COPY', 'POST'].includes(method.toUpperCase());
  if (isMutating) {
    if (method.toUpperCase() === 'MKCOL' && (normalized === TEST_DIR_URL || normalized === TEST_DIR_URL.slice(0, -1))) {
      // Allowed to create test dir
      return;
    }
    if (!normalized.startsWith(TEST_DIR_URL)) {
      throw new Error(`[SAFETY VIOLATION] Mutating method ${method} attempted outside test directory: ${normalized}`);
    }
  }
}
