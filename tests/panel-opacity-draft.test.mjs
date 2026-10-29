import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelOpacityDraft } from '../.test-build/panelOpacityDraft.js';

function harness(initial=.75) {
  const preview=[],saved=[],timers=new Map();let id=0;
  const draft=createPanelOpacityDraft(initial,{preview:v=>preview.push(v),commit:v=>saved.push(v),schedule:fn=>{timers.set(++id,fn);return id;},cancel:id=>timers.delete(id)});
  return{draft,preview,saved,timers,tick:()=>{for(const [id,fn]of [...timers]){timers.delete(id);fn();}}};
}
test('panel input previews every change without a NavData write; debounce commits only latest',()=>{
  const h=harness();for(const v of [.2,.4,.6,.9])h.draft.change(v);
  assert.deepEqual(h.preview,[.2,.4,.6,.9]);assert.deepEqual(h.saved,[]);assert.equal(h.timers.size,1);
  h.tick();assert.deepEqual(h.saved,[.9]);assert.equal(h.timers.size,0);
});
test('pointerup/blur/close/unmount flush commits final value once and clears timer',()=>{
  for(const lifecycle of ['pointerup','blur','close','unmount','pagehide']){
    const h=harness();h.draft.change(.4);h.draft.flush();h.draft.flush();h.tick();
    assert.deepEqual(h.saved,[.4],lifecycle);assert.equal(h.timers.size,0);
  }
});
test('identical input and returning to saved value cause no commit',()=>{
  const h=harness();h.draft.change(.75);assert.equal(h.timers.size,0);
  h.draft.change(.2);h.draft.change(.75);h.draft.flush();h.tick();assert.deepEqual(h.saved,[]);
});
test('incoming preferences cannot discard a pending local draft; reset persists clearing',()=>{
  const h=harness();h.draft.change(.4);h.draft.receive(.2);assert.equal(h.preview.at(-1),.4);h.draft.flush();assert.deepEqual(h.saved,[.4]);
  h.draft.receive(.4);h.draft.change(undefined);h.draft.flush();assert.deepEqual(h.saved,[.4,undefined]);h.draft.receive(.6);assert.equal(h.preview.at(-1),.6);
});
