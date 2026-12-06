/**
 * Zero-dependency RFC 6238 / RFC 4226 TOTP generator.
 * Uses pure-JS HMAC-SHA1 / HMAC-SHA256 so it works reliably over both HTTPS and plain HTTP
 * self-hosted servers (where Web Crypto `crypto.subtle` is unavailable).
 */

import { sha256Bytes } from './sha256.js';

export type TotpAlgorithm = 'SHA1' | 'SHA256';

export interface ParsedTotpConfig {
  secret: string; // Normalized uppercase Base32 (no padding/spaces)
  digits: number;
  period: number;
  algorithm: TotpAlgorithm;
  label?: string;
  issuer?: string;
}

export interface TotpCodeResult {
  code: string;
  formatted: string;
  remainingSeconds: number;
  period: number;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s\-=]+/g, '');
  if (!clean) throw new Error('TOTP 密钥不能为空。');

  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error(`TOTP 密钥包含无效 Base32 字符: ${clean[i]}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (out.length === 0) throw new Error('TOTP 密钥长度过短。');
  return new Uint8Array(out);
}

/** Pure-JS SHA-1 returning 20 bytes (RFC 3174). */
function sha1Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  const rotl = (n: number, s: number) => ((n << s) | (n >>> (32 - s))) >>> 0;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

function hmac(algorithm: TotpAlgorithm, keyBytes: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const hashFn = algorithm === 'SHA256' ? sha256Bytes : sha1Bytes;

  let k = keyBytes.length > blockSize ? hashFn(keyBytes) : keyBytes;
  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(k);

  const oKeyPad = new Uint8Array(blockSize + (algorithm === 'SHA256' ? 32 : 20));
  const iKeyPad = new Uint8Array(blockSize + message.length);
  for (let i = 0; i < blockSize; i += 1) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }
  iKeyPad.set(message, blockSize);
  const innerHash = hashFn(iKeyPad);
  oKeyPad.set(innerHash, blockSize);
  return hashFn(oKeyPad);
}

/**
 * Parse either a raw Base32 secret (`JBSWY3DPEHPK3PXP`) or an `otpauth://totp/...` URI.
 */
export function parseTotpInput(raw: string): ParsedTotpConfig | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^otpauth:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname.toLowerCase() !== 'totp') return null;
      const secretParam = parsed.searchParams.get('secret') ?? '';
      const normalizedSecret = secretParam.toUpperCase().replace(/[\s\-=]+/g, '');
      decodeBase32(normalizedSecret);

      const digitsParam = Number(parsed.searchParams.get('digits') ?? '6');
      const digits = digitsParam === 8 ? 8 : 6;
      const periodParam = Number(parsed.searchParams.get('period') ?? '30');
      const period = Number.isFinite(periodParam) && periodParam >= 10 && periodParam <= 120 ? Math.round(periodParam) : 30;
      const algParam = (parsed.searchParams.get('algorithm') ?? 'SHA1').toUpperCase().replace(/-/g, '');
      const algorithm: TotpAlgorithm = algParam === 'SHA256' ? 'SHA256' : 'SHA1';
      const label = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) || undefined;
      const issuer = parsed.searchParams.get('issuer')?.trim() || undefined;

      return { secret: normalizedSecret, digits, period, algorithm, label, issuer };
    } catch {
      return null;
    }
  }

  try {
    const normalizedSecret = trimmed.toUpperCase().replace(/[\s\-=]+/g, '');
    decodeBase32(normalizedSecret);
    return { secret: normalizedSecret, digits: 6, period: 30, algorithm: 'SHA1' };
  } catch {
    return null;
  }
}

export function normalizeTotpStorageValue(raw?: string): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = parseTotpInput(raw);
  if (!parsed) return undefined;
  // Keep compact Base32 for default SHA1/6/30; keep canonical otpauth:// URI for custom params
  if (parsed.algorithm === 'SHA1' && parsed.digits === 6 && parsed.period === 30) {
    return parsed.secret;
  }
  const params = new URLSearchParams({
    secret: parsed.secret,
    algorithm: parsed.algorithm,
    digits: String(parsed.digits),
    period: String(parsed.period),
  });
  return `otpauth://totp/SpaceNav?${params.toString()}`;
}

export function generateTotpCode(secretOrUri: string, nowMs = Date.now()): TotpCodeResult | null {
  const config = parseTotpInput(secretOrUri);
  if (!config) return null;

  const keyBytes = decodeBase32(config.secret);
  const epochSec = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSec / config.period);
  const remainingSeconds = config.period - (epochSec % config.period);

  const counterBuf = new Uint8Array(8);
  const view = new DataView(counterBuf.buffer);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const digest = hmac(config.algorithm, keyBytes, counterBuf);
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);

  const mod = config.digits === 8 ? 100_000_000 : 1_000_000;
  const code = String(binary % mod).padStart(config.digits, '0');
  const formatted = config.digits === 8
    ? `${code.slice(0, 4)} ${code.slice(4)}`
    : `${code.slice(0, 3)} ${code.slice(3)}`;

  return {
    code,
    formatted,
    remainingSeconds,
    period: config.period,
  };
}
