import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Execute the real App auto-sync effect; never access user storage or a real server.
const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('initialLoadedRef.current')) callback = node.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(callback, 'the actual App auto-sync effect exists');
const output = ts.transpileModule(`module.exports = ${callback};`, { compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS} }).outputText;

async function run({ queued = true, fail = false, initial = true, ready = true } = {}) {
  const finals = [], timers = [], statuses = [], listeners = new Map(); let calls = 0;
  class TrackedPromise extends Promise {
    finally(fn) { const result = super.finally(fn); result.catch(() => {}); finals.push(result); return result; }
  }
  const dependencies = {
    ready, initialLoadedRef:{current:!initial},
    isServerMode:()=>false,
    loadServerConnection:async()=>({autoSync:true,serverUrl:'https://unit.test',username:'qa',token:'tok'}),
    setActiveRemoteConnection:()=>{},
    loadLastSyncTime:async()=>null, loadSyncStatus:async()=>undefined,
    syncInProgressRef:{current:false}, syncQueuedRef:{current:queued}, syncTimerRef:{current:undefined},
    syncWithRemoteServer:()=>{calls++;return fail ? TrackedPromise.reject(new Error('synthetic sync failure')) : TrackedPromise.resolve({timestamp:123,message:'ok'});},
    data:{}, saveLastSyncTime:()=>{}, saveSyncStatus:value=>statuses.push(value), setData:()=>{}, reconcileSyncResult:()=>{},
    window:{setTimeout:(fn,delay)=>{assert.equal(typeof fn,'function');timers.push({fn,delay});return timers.length;},clearTimeout:()=>{},addEventListener:(event,fn)=>listeners.set(event,fn),removeEventListener:event=>listeners.delete(event)},
  };
  const module = {exports:{}};
  new Function(...Object.keys(dependencies),'module',output)(...Object.values(dependencies),module);
  const cleanup = module.exports();
  await new Promise(setImmediate);
  await Promise.all(finals);
  return { dependencies, timers, statuses, listeners, cleanup, calls:()=>calls, finals };
}

for (const fail of [false,true]) test(`initial auto-sync ${fail?'failure':'success'} can schedule queued work without a TDZ rejection`,async()=>{
  const result = await run({fail});
  assert.equal(result.calls(),1);
  assert.equal(result.timers.length,1);
  assert.equal(result.timers[0].delay,500);
  assert.equal(result.dependencies.syncQueuedRef.current,false);
  assert.equal(result.dependencies.syncInProgressRef.current,false);
  assert.equal(result.statuses[0].status,fail?'error':'success');
  result.timers[0].fn();
  await new Promise(setImmediate);
  await Promise.all(result.finals);
  assert.equal(result.calls(),2,'queued callback invokes the existing sync path');
});

test('initial sync with no queued work does not add a timer',async()=>{
  const result=await run({queued:false});
  assert.equal(result.calls(),1);assert.equal(result.timers.length,0);
});

test('subsequent edits retain the debounce delay and wake listener cleanup',async()=>{
  const result=await run({initial:false,queued:false});
  assert.equal(result.calls(),0);assert.equal(result.timers[0].delay,2500);
  assert.equal(result.listeners.size,3);
  result.timers[0].fn();await new Promise(setImmediate);await Promise.all(result.finals);
  assert.equal(result.calls(),1);
  result.cleanup();assert.equal(result.listeners.size,0);
});

test('auto-sync does nothing before navigation data is ready',async()=>{
  const result=await run({ready:false});assert.equal(result.calls(),0);assert.equal(result.timers.length,0);
});
