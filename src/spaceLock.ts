const STORAGE_KEY = 'spacenav_space_locks';

export function loadSpaceLocks(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.length > 0) result[k] = v;
    }
    return result;
  } catch {
    return {};
  }
}

export function saveSpaceLocks(locks: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(locks));
  } catch {}
}

export async function hashSpacePassword(spaceId: string, password: string): Promise<string> {
  const input = `spacenav:${spaceId}:${password}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h1 ^= input.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fnv:${(h1 >>> 0).toString(16)}`;
}

export async function verifySpacePassword(spaceId: string, password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return true;
  const candidate = await hashSpacePassword(spaceId, password);
  return candidate === storedHash;
}
