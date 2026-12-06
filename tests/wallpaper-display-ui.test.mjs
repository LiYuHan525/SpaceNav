import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as model from '../.test-build/wallpaperModel.js';
import { createInitialData } from '../.test-build/model.js';

test('display preview updates CSS immediately, coalesces persistence, and does not reload images', t => {
  const originals = Object.fromEntries(['document','setTimeout','clearTimeout'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(() => { for (const [key,value] of Object.entries(originals)) { if(value) Object.defineProperty(globalThis,key,value); else delete globalThis[key]; } });
  const css = new Map(), timers = new Map(); let nextId = 0, writes = 0, stateUpdates = 0;
  let data = createInitialData();
  const root = { dataset:{}, style:{setProperty:(key,value)=>css.set(key,value)} };
  Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:root}});
  globalThis.setTimeout = callback => { const id=++nextId; timers.set(id,callback); return id; };
  globalThis.clearTimeout = id => timers.delete(id);
  const forbidden = () => { throw Error('Display preview must not touch image/network services'); };
  const mocks = {
    react: {useCallback:fn=>fn, useRef:value=>({current:value}), useState:value=>[value,()=>stateUpdates++], useEffect:()=>{}},
    './wallpaperModel':model,
    './wallpaperCache':{getWallpaperBlob:forbidden,putWallpaperBlob:forbidden,pruneWallpaperCache:forbidden},
    './wallpaperImage':{prepareWallpaper:forbidden},
    './apiClient':{uploadWallpaperToServer:forbidden,downloadWallpaperFromServer:forbidden,isServerMode:()=>false,normalizeServerUrl:u=>u},
    './storage':{transactNavigation:forbidden,loadServerConnection:forbidden,SERVER_CONNECTION_KEY:'spaceNavServerConnection'},
  };
  const output=ts.transpileModule(readFileSync(new URL('../src/useWallpaper.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const module={exports:{}};
  new Function('require','module','exports',output)(name=>{assert.ok(name in mocks,name);return mocks[name];},module,module.exports);
  const hook=module.exports.useWallpaper(data,update=>{const next=update(data);if(next!==data) writes++;data=next;},true);
  hook.change({fit:'contain',positionY:0});
  for(let positionX=0;positionX<=100;positionX++) hook.change({positionX});
  assert.equal(css.get('--wallpaper-fit'),'contain');
  assert.equal(root.dataset.wallpaperFit,'contain');
  assert.equal(css.get('--wallpaper-position-x'),'100%');
  assert.equal(css.get('--wallpaper-position-y'),'0%');
  assert.equal(writes,0,'rapid input has not serialized navigation data');
  assert.equal(stateUpdates,0,'preview does not rerender the App hook');
  assert.equal(timers.size,1,'one debounce timer');
  [...timers.values()][0]();
  assert.equal(writes,1);
  assert.equal(data.preferences.wallpaper.positionX,100);
  assert.equal(data.preferences.wallpaper.positionY,0);
  hook.flushDisplay();
  assert.equal(writes,1,'blur/pointer-up following a flush is a no-op');
  hook.change({fit:'cover',positionX:50,positionY:50});
  hook.flushDisplay();
  assert.equal(writes,2,'explicit completion flushes pending changes');
  assert.equal(data.preferences.wallpaper.fit,'cover');
});
