import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import path from 'node:path';

interface CachedFaviconRecord {
  origin: string;
  mime: string;
  dataBase64: string;
  updatedAt: number;
  source?: 'remote' | 'client';
  failed?: boolean;
}

const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days for server-fetched icons
const CLIENT_CACHE_TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days for extension-synced icons
const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes for failed lookups
const FETCH_TIMEOUT_MS = 4500;
const MAX_ICON_BYTES = 512 * 1024; // 512 KB max for favicon
const MAX_HTML_BYTES = 96 * 1024; // 96 KB max for HTML head inspection

const inFlight = new Map<string, Promise<{ buffer: Buffer; mime: string } | null>>();

function faviconsDirPath(dataDir: string): string {
  return path.join(dataDir, 'favicons');
}

function originCacheKey(origin: string): string {
  return crypto.createHash('sha256').update(origin.toLowerCase()).digest('hex').slice(0, 32);
}

function detectImageMime(buf: Buffer, contentTypeHeader?: string): string | null {
  if (buf.length < 4) return null;
  // PNG
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  // ICO / CUR
  if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
    return 'image/x-icon';
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP
  if (
    buf.length >= 12
    && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // SVG
  const headText = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'image/svg+xml';
  }
  if (contentTypeHeader && /^image\/(png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)/i.test(contentTypeHeader)) {
    const clean = contentTypeHeader.split(';')[0].trim().toLowerCase();
    // Guard against HTML error pages disguised with wrong headers
    if (!headText.toLowerCase().startsWith('<!doctype html') && !headText.toLowerCase().startsWith('<html')) {
      return clean;
    }
  }
  return null;
}

function requestBuffer(
  targetUrl: string,
  maxBytes: number,
  redirectDepth = 0,
): Promise<{ status: number; headers: IncomingHttpHeaders; buffer: Buffer }> {
  return new Promise((resolve, reject) => {
    if (redirectDepth > 4) {
      reject(new Error('Too many redirects'));
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(err);
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error('Unsupported protocol'));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        timeout: FETCH_TIMEOUT_MS,
        rejectUnauthorized: false, // Support internal NAS / homelab self-signed certs
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
      },
      res => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          try {
            const nextUrl = new URL(res.headers.location, parsed).toString();
            requestBuffer(nextUrl, maxBytes, redirectDepth + 1).then(resolve, reject);
          } catch (err) {
            reject(err);
          }
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= maxBytes) {
            chunks.push(chunk);
          } else {
            req.destroy();
            resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) });
          }
        });
        res.on('end', () => {
          resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

export function extractIconHrefFromHtml(html: string, baseUrl: string): string | null {
  const linkRegex = /<link\b[^>]*>/gi;
  const relRegex = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  const hrefRegex = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

  const candidates: { href: string; priority: number }[] = [];
  const matches = html.match(linkRegex) ?? [];

  for (const tag of matches) {
    const relMatch = tag.match(relRegex);
    const hrefMatch = tag.match(hrefRegex);
    if (!relMatch || !hrefMatch) continue;
    const rel = (relMatch[1] || relMatch[2] || relMatch[3] || '').toLowerCase();
    const rawHref = (hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || '').trim();
    if (!rawHref || rawHref.startsWith('data:')) continue;

    let priority = 0;
    if (rel === 'icon' || rel === 'shortcut icon') priority = 3;
    else if (rel.includes('apple-touch-icon')) priority = 2;
    else if (rel.split(/\s+/).includes('icon')) priority = 1;

    if (priority > 0) {
      try {
        const resolved = new URL(rawHref, baseUrl).toString();
        candidates.push({ href: resolved, priority });
      } catch {
        // Ignore invalid URL
      }
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates[0]?.href ?? null;
}

async function fetchFaviconRemote(pageUrl: string, origin: string): Promise<{ buffer: Buffer; mime: string } | null> {
  // 1. Try /favicon.ico at origin first (fastest for 80%+ of sites & LAN services)
  try {
    const icoUrl = new URL('/favicon.ico', origin).toString();
    const res = await requestBuffer(icoUrl, MAX_ICON_BYTES);
    if (res.status >= 200 && res.status < 300) {
      const mime = detectImageMime(res.buffer, String(res.headers['content-type'] || ''));
      if (mime) return { buffer: res.buffer, mime };
    }
  } catch {
    // Proceed to HTML inspection
  }

  // 2. Try parsing <link rel="icon"> from target page HTML
  try {
    const htmlRes = await requestBuffer(pageUrl, MAX_HTML_BYTES);
    if (htmlRes.status >= 200 && htmlRes.status < 300 && htmlRes.buffer.length > 0) {
      const html = htmlRes.buffer.toString('utf8');
      const iconUrl = extractIconHrefFromHtml(html, pageUrl);
      if (iconUrl) {
        const iconRes = await requestBuffer(iconUrl, MAX_ICON_BYTES);
        if (iconRes.status >= 200 && iconRes.status < 300) {
          const mime = detectImageMime(iconRes.buffer, String(iconRes.headers['content-type'] || ''));
          if (mime) return { buffer: iconRes.buffer, mime };
        }
      }
    }
  } catch {
    // Ignore and return null so client uses fallback letter badge
  }

  return null;
}

export async function getOrFetchFavicon(
  dataDir: string,
  rawPageUrl: string,
): Promise<{ buffer: Buffer; mime: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawPageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  const origin = parsed.origin;
  const key = originCacheKey(origin);
  const cacheFile = path.join(faviconsDirPath(dataDir), `${key}.json`);

  // Check disk cache first
  try {
    const text = await fs.readFile(cacheFile, 'utf8');
    const record = JSON.parse(text) as CachedFaviconRecord;
    const age = Date.now() - (record.updatedAt || 0);
    const validTtl = record.source === 'client' ? CLIENT_CACHE_TTL_MS : CACHE_TTL_MS;
    if (record.failed) {
      if (age < NEGATIVE_CACHE_TTL_MS) return null;
    } else if (record.dataBase64 && record.mime && age < validTtl) {
      return {
        buffer: Buffer.from(record.dataBase64, 'base64'),
        mime: record.mime,
      };
    }
  } catch {
    // Cache miss
  }

  const existingFlight = inFlight.get(key);
  if (existingFlight) return existingFlight;

  const flight = (async () => {
    const fetched = await fetchFaviconRemote(parsed.toString(), origin);
    await fs.mkdir(faviconsDirPath(dataDir), { recursive: true }).catch(() => undefined);
    if (fetched) {
      const record: CachedFaviconRecord = {
        origin,
        mime: fetched.mime,
        dataBase64: fetched.buffer.toString('base64'),
        updatedAt: Date.now(),
        source: 'remote',
      };
      await fs.writeFile(cacheFile, JSON.stringify(record), 'utf8').catch(() => undefined);
      return fetched;
    } else {
      const negativeRecord: CachedFaviconRecord = {
        origin,
        mime: '',
        dataBase64: '',
        updatedAt: Date.now(),
        failed: true,
      };
      await fs.writeFile(cacheFile, JSON.stringify(negativeRecord), 'utf8').catch(() => undefined);
      return null;
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, flight);
  return flight;
}

/**
 * Persist a favicon uploaded by an authenticated client (e.g. Chrome extension syncing
 * LAN/intranet or overseas favicons that the server cannot fetch directly).
 */
export async function saveUploadedFavicon(
  dataDir: string,
  rawPageUrl: string,
  imageBuffer: Buffer,
  contentTypeHeader?: string,
): Promise<{ origin: string; mime: string; bytes: number }> {
  let parsed: URL;
  try {
    parsed = new URL(rawPageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅支持 HTTP(S) 网址的图标同步。');
    }
  } catch {
    throw new Error('无效的网站 URL。');
  }

  if (!imageBuffer || imageBuffer.length === 0) {
    throw new Error('图标内容为空。');
  }
  if (imageBuffer.length > MAX_ICON_BYTES) {
    throw new Error(`图标体积超过上限 (${Math.round(MAX_ICON_BYTES / 1024)} KB)。`);
  }

  const mime = detectImageMime(imageBuffer, contentTypeHeader);
  if (!mime) {
    throw new Error('不支持的图标图片格式。');
  }

  const origin = parsed.origin;
  const key = originCacheKey(origin);
  const dir = faviconsDirPath(dataDir);
  const cacheFile = path.join(dir, `${key}.json`);
  const tempFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;

  const record: CachedFaviconRecord = {
    origin,
    mime,
    dataBase64: imageBuffer.toString('base64'),
    updatedAt: Date.now(),
    source: 'client',
  };

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(tempFile, JSON.stringify(record), 'utf8');
  await fs.rename(tempFile, cacheFile);

  return { origin, mime, bytes: imageBuffer.length };
}
