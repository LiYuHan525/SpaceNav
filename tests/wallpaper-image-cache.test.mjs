import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MAX_WALLPAPER_BYTES, wallpaperMimeFromBytes, wallpaperDimensions, prepareWallpaper, validateWallpaperBlob } from '../.test-build/wallpaperImage.js';
import { getWallpaperBlob, putWallpaperBlob, isWallpaperUploaded, markWallpaperUploaded, pruneWallpaperCache } from '../.test-build/wallpaperCache.js';

const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const jpegBytes = Uint8Array.from([255, 216, 255, 224, 0, 0, 0, 0]);
const webpBytes = Uint8Array.from([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const png = () => new Blob([pngBytes], { type: 'image/png' });
const webp = () => new Blob([webpBytes], { type: 'image/webp' });

const jpeg = () => new Blob([jpegBytes], { type: 'image/jpeg' });

async function reference(blob, mime = blob.type) {
  const id = createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex');
  const extension = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' }[mime];
  return { id, version: id, file: `assets/wallpapers/wallpaper-${id}.${extension}`, mime };
}

function globals(t, values) {
  const originals = Object.fromEntries(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
}

// Native decoding/IndexedDB are exercised by browser QA. These stubs verify the
// pipeline calls native decoders, releases resources, and handles their failures.
function browser(t, options = {}) {
  const state = { closed: 0, decoded: [] };
  globals(t, {
    createImageBitmap: async blob => {
      state.decoded.push(blob);
      if (options.decodeError) throw options.decodeError;
      return { width: options.width ?? 6000, height: options.height ?? 4000, close: () => state.closed++ };
    },
  });
  return state;
}

test('image signatures require JPEG, full PNG signature, or RIFF WEBP bytes', () => {
  assert.equal(wallpaperMimeFromBytes(pngBytes), 'image/png');
  assert.equal(wallpaperMimeFromBytes(jpegBytes), 'image/jpeg');
  assert.equal(wallpaperMimeFromBytes(webpBytes), 'image/webp');
  for (const bytes of [new Uint8Array(), pngBytes.slice(0, 7), webpBytes.slice(0, 11), new TextEncoder().encode('<svg></svg>'), Uint8Array.from([82, 73, 70, 70, 0, 0, 0, 0, 65, 86, 73, 32])]) {
    assert.equal(wallpaperMimeFromBytes(bytes), null);
  }
});

test('3840×2160 与超过 2560×1440 的高分辨率原图不会缩放，并保留宽高', () => {
  assert.deepEqual(wallpaperDimensions(3840, 2160), { width: 3840, height: 2160 });
  assert.deepEqual(wallpaperDimensions(6000, 4000), { width: 6000, height: 4000 });
  assert.deepEqual(wallpaperDimensions(7680, 4320), { width: 7680, height: 4320 });
  assert.deepEqual(wallpaperDimensions(320, 200), { width: 320, height: 200 });
  for (const size of [[0, 1], [1, -1], [NaN, 1], [1, Infinity]]) assert.throws(() => wallpaperDimensions(...size));
});

test('prepare rejects unsupported, oversized, empty, and mislabeled inputs before decoding', async t => {
  const state = browser(t);
  await assert.rejects(prepareWallpaper(new Blob(['<svg/>'], { type: 'image/svg+xml' })), /JPEG/);
  await assert.rejects(prepareWallpaper(new Blob([new Uint8Array(MAX_WALLPAPER_BYTES + 1)], { type: 'image/png' })), /15 MB/);
  await assert.rejects(prepareWallpaper(new Blob([], { type: 'image/png' })), /15 MB/);
  await assert.rejects(prepareWallpaper(new Blob([pngBytes], { type: 'image/jpeg' })), /文件类型/);
  assert.equal(state.decoded.length, 0);
});

test('JPEG 原图保持原格式、原始二进制字节与对应 .jpg 扩展名', async t => {
  const state = browser(t, { width: 3840, height: 2160 });
  const input = jpeg();
  const result = await prepareWallpaper(input);
  assert.equal(result.ref.mime, 'image/jpeg');
  assert.ok(result.ref.file.endsWith('.jpg'));
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), Buffer.from(jpegBytes));
  assert.equal(result.ref.id, createHash('sha256').update(jpegBytes).digest('hex'));
  assert.equal(state.closed, 1);
});

test('PNG 原图保持原格式、原始二进制字节与对应 .png 扩展名', async t => {
  const state = browser(t, { width: 5120, height: 2880 });
  const input = png();
  const result = await prepareWallpaper(input);
  assert.equal(result.ref.mime, 'image/png');
  assert.ok(result.ref.file.endsWith('.png'));
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), Buffer.from(pngBytes));
  assert.equal(result.ref.id, createHash('sha256').update(pngBytes).digest('hex'));
  assert.equal(state.closed, 1);
});

test('WebP 原图保持原格式、原始二进制字节与对应 .webp 扩展名', async t => {
  const state = browser(t, { width: 2560, height: 1440 });
  const input = webp();
  const result = await prepareWallpaper(input);
  assert.equal(result.ref.mime, 'image/webp');
  assert.ok(result.ref.file.endsWith('.webp'));
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), Buffer.from(webpBytes));
  assert.equal(result.ref.id, createHash('sha256').update(webpBytes).digest('hex'));
  assert.equal(state.closed, 1);
});

test('原始 SHA-256 计算针对原始二进制字节，不同内容得到不同 Hash', async t => {
  browser(t);
  const result1 = await prepareWallpaper(jpeg());
  const result2 = await prepareWallpaper(png());
  assert.notEqual(result1.ref.id, result2.ref.id);
  assert.equal(result1.ref.id, createHash('sha256').update(jpegBytes).digest('hex'));
  assert.equal(result2.ref.id, createHash('sha256').update(pngBytes).digest('hex'));
});

test('validation accepts an octet-stream download only after real signature, hash, and decoding checks', async t => {
  const state = browser(t);
  const source = png();
  const ref = await reference(source);
  await validateWallpaperBlob(ref, new Blob([source], { type: 'application/octet-stream' }));
  assert.equal(state.decoded.length, 1);
  assert.equal(state.decoded[0].type, ref.mime);
  assert.equal(state.closed, 1);
});

test('validation rejects MIME mismatch, forged signatures, changed bytes, and noncanonical refs', async t => {
  const state = browser(t);
  const ref = await reference(png());
  await assert.rejects(validateWallpaperBlob(ref, new Blob([pngBytes], { type: 'image/jpeg' })), /MIME/);
  await assert.rejects(validateWallpaperBlob(ref, new Blob([jpegBytes], { type: 'application/octet-stream' })), /文件类型/);
  await assert.rejects(validateWallpaperBlob(ref, new Blob([pngBytes, 'changed'], { type: 'image/png' })), /校验失败/);
  await assert.rejects(validateWallpaperBlob({ ...ref, file: '../wallpaper.png' }, png()));
  assert.equal(state.decoded.length, 0);
});

test('valid image headers and hashes still require successful native decoding', async t => {
  const state = browser(t, { decodeError: new Error('decoder rejected corrupt image') });
  await assert.rejects(validateWallpaperBlob(await reference(png()), png()), /decoder rejected/);
  await assert.rejects(prepareWallpaper(png()), /decoder rejected/);
  assert.equal(state.decoded.length, 2);
});

test('Image fallback releases its object URL after successful validation', async t => {
  let revoked = 0;
  class TestImage {
    naturalWidth = 10;
    naturalHeight = 10;
    set src(value) { if (value) queueMicrotask(() => this.onload?.()); }
  }
  globals(t, { createImageBitmap: undefined, Image: TestImage });
  t.mock.method(URL, 'createObjectURL', () => 'blob:wallpaper-test');
  t.mock.method(URL, 'revokeObjectURL', url => { assert.equal(url, 'blob:wallpaper-test'); revoked++; });
  await validateWallpaperBlob(await reference(png()), png());
  assert.equal(revoked, 1);
});

test('cache APIs surface IndexedDB failures without writing navigation storage', async t => {
  browser(t);
  let storageWrites = 0;
  globals(t, {
    indexedDB: undefined,
    localStorage: { setItem: () => storageWrites++ },
    chrome: { storage: { local: { set: () => storageWrites++ } } },
  });
  const blob = png();
  const ref = await reference(blob);
  for (const action of [
    () => getWallpaperBlob(ref),
    () => putWallpaperBlob(ref, blob),
    () => isWallpaperUploaded(ref, 'https://dav.example.test/'),
    () => markWallpaperUploaded(ref, 'https://dav.example.test/'),
    () => pruneWallpaperCache([ref]),
  ]) await assert.rejects(action(), /缓存/);
  assert.equal(storageWrites, 0);
});
test('IndexedDB 保存与读取的原始字节完全一致，且支持正常读取旧 WebP 缓存', async t => {
  const store = new Map();
  const mockDb = {
    transaction: () => {
      const tx = {
        objectStore: () => ({
          get: key => {
            const req = { result: store.get(key), onsuccess: null };
            queueMicrotask(() => req.onsuccess?.({ target: req }));
            return req;
          },
          put: entry => {
            store.set(entry.key, entry);
            const req = { onsuccess: null };
            queueMicrotask(() => req.onsuccess?.({ target: req }));
            return req;
          },
          delete: key => {
            store.delete(key);
            const req = { onsuccess: null };
            queueMicrotask(() => req.onsuccess?.({ target: req }));
            return req;
          },
        }),
        oncomplete: null,
        onerror: null,
        abort() {},
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
    close() {},
  };
  globals(t, {
    indexedDB: {
      open: () => {
        const req = { result: mockDb, onsuccess: null, onupgradeneeded: null };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
  });

  // 1. JPEG 原图保存与读取
  const jpegRef = await reference(jpeg(), 'image/jpeg');
  await putWallpaperBlob(jpegRef, jpeg());
  const retrievedJpeg = await getWallpaperBlob(jpegRef);
  assert.ok(retrievedJpeg);
  assert.equal(retrievedJpeg.type, 'image/jpeg');
  assert.deepEqual(Buffer.from(await retrievedJpeg.arrayBuffer()), Buffer.from(jpegBytes));

  // 2. PNG 原图保存与读取
  const pngRef = await reference(png(), 'image/png');
  await putWallpaperBlob(pngRef, png());
  const retrievedPng = await getWallpaperBlob(pngRef);
  assert.ok(retrievedPng);
  assert.equal(retrievedPng.type, 'image/png');
  assert.deepEqual(Buffer.from(await retrievedPng.arrayBuffer()), Buffer.from(pngBytes));

  // 3. 旧 WebP 缓存正常读取
  const webpRef = await reference(webp(), 'image/webp');
  await putWallpaperBlob(webpRef, webp());
  const retrievedWebp = await getWallpaperBlob(webpRef);
  assert.ok(retrievedWebp);
  assert.equal(retrievedWebp.type, 'image/webp');
  assert.deepEqual(Buffer.from(await retrievedWebp.arrayBuffer()), Buffer.from(webpBytes));
});

test('validateWallpaperBlob accepts JPEG, PNG and legacy WebP blobs with correct hashes', async t => {
  browser(t);
  const jpegRef = await reference(jpeg(), 'image/jpeg');
  const pngRef = await reference(png(), 'image/png');
  const webpRef = await reference(webp(), 'image/webp');
  await validateWallpaperBlob(jpegRef, jpeg());
  await validateWallpaperBlob(pngRef, png());
  await validateWallpaperBlob(webpRef, webp());
});

test('Image fallback releases its object URL after decoding fails', async t => {
  let revoked = 0;
  class TestImage {
    set src(value) { if (value) queueMicrotask(() => this.onerror?.()); }
  }
  globals(t, { createImageBitmap: undefined, Image: TestImage });
  t.mock.method(URL, 'createObjectURL', () => 'blob:wallpaper-test');
  t.mock.method(URL, 'revokeObjectURL', () => revoked++);
  await assert.rejects(validateWallpaperBlob(await reference(png()), png()), /有效的 JPEG/);
  assert.equal(revoked, 1);
});