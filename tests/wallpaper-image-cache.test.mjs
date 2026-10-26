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
  const state = { closed: 0, draws: [], encodes: [], decoded: [] };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => options.noContext ? null : { drawImage: (...args) => state.draws.push(args) },
    toBlob: (callback, mime, quality) => {
      state.encodes.push({ mime, quality });
      callback(mime === 'image/webp' ? (options.webp === undefined ? webp() : options.webp) : (options.png === undefined ? png() : options.png));
    },
  };
  state.canvas = canvas;
  globals(t, {
    createImageBitmap: async blob => {
      state.decoded.push(blob);
      if (options.decodeError) throw options.decodeError;
      return { width: options.width ?? 6000, height: options.height ?? 4000, close: () => state.closed++ };
    },
    document: { createElement: tag => { assert.equal(tag, 'canvas'); return canvas; } },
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

test('wallpaper resizing preserves aspect ratio, bounds each dimension, and does not upscale', () => {
  assert.deepEqual(wallpaperDimensions(6000, 4000), { width: 2160, height: 1440 });
  assert.deepEqual(wallpaperDimensions(8000, 2000), { width: 2560, height: 640 });
  assert.deepEqual(wallpaperDimensions(1000, 4000), { width: 360, height: 1440 });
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

test('prepare draws within bounds, prefers WebP quality .86, and hashes encoded bytes', async t => {
  const state = browser(t, { width: 8000, height: 4000 });
  const result = await prepareWallpaper(png());
  assert.equal(result.blob.type, 'image/webp');
  assert.deepEqual(result.ref, await reference(result.blob));
  assert.deepEqual(state.draws[0].slice(1), [0, 0, 2560, 1280]);
  assert.deepEqual(state.encodes, [{ mime: 'image/webp', quality: 0.86 }]);
  assert.equal(state.closed, 1);
  assert.equal(state.canvas.width, 0);
  assert.equal(state.canvas.height, 0);
});

test('prepare falls back to native PNG when WebP cannot be encoded', async t => {
  const state = browser(t, { webp: null });
  const result = await prepareWallpaper(png());
  assert.equal(result.blob.type, 'image/png');
  assert.deepEqual(result.ref, await reference(result.blob));
  assert.deepEqual(state.encodes.map(item => item.mime), ['image/webp', 'image/png']);
  assert.equal(state.closed, 1);
});

test('prepare accepts native PNG fallback returned for an unsupported WebP encoder', async t => {
  const state = browser(t, { webp: png() });
  assert.equal((await prepareWallpaper(png())).ref.mime, 'image/png');
  assert.equal(state.encodes.length, 1);
  assert.equal(state.closed, 1);
});

test('prepare releases decoded image and canvas after encoding failure', async t => {
  const state = browser(t, { webp: null, png: null });
  await assert.rejects(prepareWallpaper(png()), /转换失败/);
  assert.equal(state.closed, 1);
  assert.equal(state.canvas.width, 0);
  assert.equal(state.canvas.height, 0);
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
test('prepare releases the decoded image when canvas context creation fails', async t => {
  const state = browser(t, { noContext: true });
  await assert.rejects(prepareWallpaper(png()), /处理背景图片/);
  assert.equal(state.closed, 1);
  assert.equal(state.canvas.width, 0);
  assert.equal(state.canvas.height, 0);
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