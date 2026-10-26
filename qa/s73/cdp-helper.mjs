import { writeFileSync } from 'node:fs';

export async function connectCDP() {
  const res = await fetch('http://127.0.0.1:9222/json/list');
  const list = await res.json();
  const page = list.find(p => p.url.includes('127.0.0.1:4174'));
  if (!page) throw new Error('Target page not found on port 4174');
  
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let id = 1;
  const callbacks = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && callbacks.has(msg.id)) {
      const cb = callbacks.get(msg.id);
      callbacks.delete(msg.id);
      if (msg.error) cb.reject(new Error(msg.error.message));
      else cb.resolve(msg.result);
    }
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const msgId = id++;
    callbacks.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return result.result?.value;
  };

  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    });
  };

  const screenshot = async (filePath) => {
    const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    writeFileSync(filePath, Buffer.from(result.data, 'base64'));
  };

  const clickAt = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y });
  };

  const rightClickAt = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right', clickCount: 1, x, y });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'right', clickCount: 1, x, y });
  };

  const typeText = async (text) => {
    for (const char of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', text: char });
      await send('Input.dispatchKeyEvent', { type: 'keyUp' });
    }
  };

  const close = () => {
    ws.close();
  };

  return { send, evaluate, setViewport, screenshot, clickAt, rightClickAt, typeText, close };
}

