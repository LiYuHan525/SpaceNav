import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialData } from '../.test-build/model.js';
import { smartMerge, extractSyncPayload } from '../.test-build/syncMerge.js';
import { refreshPinyinIndex, PINYIN_INDEX_KEY } from '../.test-build/pinyinIndexStorage.js';
import { searchBookmarks } from '../.test-build/search.js';
import { transactNavigation, STORAGE_KEY } from '../.test-build/storage.js';

test('WebDAV merged additions and renames maintain the local cache through the existing transaction',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'chrome');t.after(()=>{if(original)Object.defineProperty(globalThis,'chrome',original);else delete globalThis.chrome;});
 const nav=createInitialData();nav.bookmarks=[{id:'qa-old',spaceId:'work',folderId:null,groupId:null,name:'楚雄平台',externalUrl:'https://unit.test/',icon:'S',color:'blue',order:0,updatedAt:100}];nav.preferences.updatedAt=100;
 const values={[STORAGE_KEY]:structuredClone(nav)},writes=[];
 Object.defineProperty(globalThis,'chrome',{configurable:true,value:{runtime:{id:'test'},storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(key=>key in values).map(key=>[key,structuredClone(values[key])])),set:async items=>{writes.push(Object.keys(items));for(const[key,value]of Object.entries(items))values[key]=structuredClone(value);}}}}});
 await refreshPinyinIndex(nav.bookmarks);
 const remote=structuredClone(nav);remote.bookmarks[0]={...remote.bookmarks[0],name:'珠海边检项目',updatedAt:200};remote.bookmarks.push({...remote.bookmarks[0],id:'qa-new',name:'新疆阿克苏 K8S'});remote.preferences.updatedAt=200;
 const merged=smartMerge(nav,extractSyncPayload(remote,200));
 await transactNavigation(()=>merged);
 const before=JSON.stringify(values[STORAGE_KEY]);const index=await refreshPinyinIndex(merged.bookmarks);
 const options={scope:'space',spaceId:'work',folderId:null,index};
 assert.deepEqual(searchBookmarks(merged.bookmarks,{...options,query:'bj'}).map(b=>b.id),['qa-old']);
 assert.deepEqual(searchBookmarks(merged.bookmarks,{...options,query:'aks'}).map(b=>b.id),['qa-new']);
 assert.deepEqual(searchBookmarks(merged.bookmarks,{...options,query:'cx'}),[]);
 assert.equal(JSON.stringify(values[STORAGE_KEY]),before);
 assert.equal(index.size,2);assert.deepEqual(writes.at(-1),[PINYIN_INDEX_KEY]);
 assert.doesNotMatch(JSON.stringify(extractSyncPayload(values[STORAGE_KEY])),/fullPinyin|syllableOffsets|spacenav:pinyin-index/);
});
